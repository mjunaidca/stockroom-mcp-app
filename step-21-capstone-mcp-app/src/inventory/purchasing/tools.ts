// Step 21: the purchasing tools (SPEC.md 3.2 to 3.4, 5): review_reorders,
// draft_purchase_order, submit_purchase_order, approve_purchase_order,
// send_purchase_order, track_purchase_orders, receive_delivery,
// cancel_purchase_order. Registered for ONE caller: `tenant` comes from the
// verified token, and its role was read from the database on this request.
//
// Every move a PO makes goes through decide() in ./rules.ts, inside the same
// transaction that writes it (with the PO row locked), so two people pressing
// buttons at once can't both move it. Confirmations happen BEFORE that
// transaction, and the move is decided again inside it.
import type { McpServer, RequestStateCodec } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, type TenantTx } from "../../platform/db";
import { confirmFields, confirmFirst, type Sealed } from "../../platform/confirm";
import { databaseUnavailable, readOnly } from "../../platform/server";
import { readSettings } from "../../platform/settings";
import { logEvent, type TenantContext } from "../../platform/tenant";
import { deliveryNote, fence, plainLine, quoteValue } from "../../platform/untrusted";
import { findSupplier, notFound, pickOne } from "../catalog";
import { recordMovement, stockFacts } from "../stock/queries";
import { reviewReorders } from "../stock/rules";
import { widget } from "../widgets";
import { companyFacts, loadPo, openDraftId, poNumberOf, poView, setDraftLine, today, touchPo, type Po, type PoView } from "./queries";
import { decide, expectedOn, isLate, planReceipt, type PoAction } from "./rules";

const PO_NUMBER = z
  .string()
  .trim()
  .regex(/^PO-[1-9][0-9]{0,8}$/i, "A PO number such as PO-12.")
  .transform((v) => v.toUpperCase());
const SKU = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/, "A SKU: letters, digits and . _ / -, up to 40.");
const REASON = plainLine(200);

// A refusal decided inside a write transaction: thrown so the transaction
// rolls back, then shown as a plain tool error.
class Refused extends Error {}
const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });

const lineView = z.object({ sku: z.string(), name: z.string(), qty_ordered: z.number(), qty_received: z.number(), unit_cost: z.number() });
const poShape = z.object({
  po_number: z.string(),
  supplier: z.string(),
  status: z.string(),
  late: z.boolean(),
  created_on: z.string(),
  sent_on: z.string().nullable(),
  expected_on: z.string().nullable(),
  total: z.number(),
  reject_reason: z.string().nullable(),
  closed_reason: z.string().nullable(),
  lines: z.array(lineView),
  actions: z.array(z.enum(["submit", "approve", "reject", "send"])).describe("What this person may do with it now."),
  print_url: z.string().nullable().describe("The printable PO, a signed-in page (approved or later)."),
});
const poOutput = z.object({ po: poShape });
const poCard = { ui: { resourceUri: widget("po-card").uri } };

const notFoundPo = (n: string) => `There is no purchase order ${n} in this company. track_purchase_orders lists them.`;

// The text a PO reply carries: plain facts, with every word a person typed
// (the supplier's name, reasons) quoted as data.
function describe(view: PoView, lead?: string): string {
  const head =
    `${lead ? `${lead} ` : ""}${view.po_number} for ${quoteValue(view.supplier)}: ${view.status.replace("_", " ")}, ${view.lines.length} line(s), total ${view.total.toFixed(2)}` +
    (view.expected_on ? `, due ${view.expected_on}` : "") +
    (view.late ? " (LATE)" : "") +
    (view.actions.length ? `. You can now: ${view.actions.join(", ")}.` : ".");
  const notes = fence("Reasons on this purchase order", [
    ...(view.reject_reason ? [{ label: "rejected because", value: view.reject_reason }] : []),
    ...(view.closed_reason ? [{ label: "closed because", value: view.closed_reason }] : []),
  ]);
  return notes ? `${head}\n${notes}` : head;
}

export function registerPurchasingTools(server: McpServer, tenant: TenantContext, confirmations: RequestStateCodec<Sealed>): void {
  const actor = { userId: tenant.userId, role: tenant.role };

  // The PO as this person sees it, inside an open transaction.
  async function viewIn(tx: TenantTx, poNumber: string, approvalLimit?: number): Promise<PoView> {
    const po = (await loadPo(tx, poNumber))!;
    const limit = approvalLimit ?? (await readSettings(tx)).approvalLimit;
    return poView(po, tenant.orgId, actor, await companyFacts(tenant.orgId, limit, actor));
  }

  // Load, lock and decide, in one write transaction.
  async function decided(tx: TenantTx, poNumber: string, action: PoAction, extra: { reason?: string; allLinesFull?: boolean } = {}) {
    const settings = await readSettings(tx);
    const po = await loadPo(tx, poNumber, { lock: true });
    if (!po) throw new Refused(notFoundPo(poNumber));
    const company = await companyFacts(tenant.orgId, settings.approvalLimit, actor, { tx, supplierId: po.supplierId, poId: po.poId });
    const d = decide(action, po, actor, company, extra);
    if (!d.ok) throw new Refused(d.reason);
    return { po, d, settings };
  }

  // -------------------------------------------------------------- review
  server.registerTool(
    "review_reorders",
    {
      title: "Review what to reorder",
      description:
        "What should I order, reorder review, what is running low, weekly order: lists what needs reordering, grouped by supplier, each line with the quantity to buy and why " +
        "(on hand, on order, reorder point, pack size, lead time), each supplier with its total and how far it is from the minimum order and free freight. " +
        "Also lists items with no supplier set, and suggested reorder points for items that sell but have none. It changes nothing: draft_purchase_order makes the drafts.",
      inputSchema: z.object({ supplier: z.string().trim().min(1).max(120).optional().describe("Only this supplier (name or words from it).") }),
      outputSchema: z.object({
        currency: z.string(),
        suppliers: z.array(
          z.object({
            supplier: z.string(),
            lines: z.array(z.object({ sku: z.string(), name: z.string(), qty: z.number(), pack_size: z.number(), unit_cost: z.number().nullable(), reason: z.string() })),
            total: z.number(),
            gap_to_min_order: z.number(),
            gap_to_free_freight: z.number().nullable(),
            reason: z.string(),
          }),
        ),
        no_supplier_set: z.array(z.object({ sku: z.string(), name: z.string(), qty: z.number(), pack_size: z.number(), unit_cost: z.number().nullable(), reason: z.string() })),
        suggested_reorder_points: z.array(z.object({ sku: z.string(), name: z.string(), suggested: z.number(), reason: z.string() })),
      }),
      annotations: readOnly,
      _meta: { ui: { resourceUri: widget("reorder-form").uri } },
    },
    async ({ supplier }) => {
      try {
        const out = await forTenant(tenant, "read", async (tx) => {
          let supplierId: number | undefined;
          if (supplier) {
            const s = await findSupplier(tx, supplier);
            if (s.kind === "none") throw new Refused(notFound("supplier", supplier));
            if (s.kind === "many") throw new Refused(pickOne("supplier", supplier, s.candidates.map((c) => ({ label: c.name }))));
            supplierId = s.item.supplierId;
          }
          return { review: reviewReorders(await stockFacts(tx, { supplierId })), currency: (await readSettings(tx)).currency };
        });
        const { review, currency } = out;
        const line = (l: { sku: string; name: string; qty: number; packSize: number; unitCost: number | null; reason: string }) => ({
          sku: l.sku,
          name: l.name,
          qty: l.qty,
          pack_size: l.packSize,
          unit_cost: l.unitCost,
          reason: l.reason,
        });
        const data = {
          currency,
          suppliers: review.bySupplier.slice(0, 50).map((g) => ({
            supplier: g.supplier.name,
            lines: g.lines.slice(0, 50).map(line),
            total: g.total,
            gap_to_min_order: g.gapToMinOrder,
            gap_to_free_freight: g.gapToFreeFreight,
            reason: g.reason,
          })),
          no_supplier_set: review.noSupplierSet.slice(0, 50).map(line),
          suggested_reorder_points: review.suggestedReorderPoints.slice(0, 50).map((s) => ({ sku: s.sku, name: s.name, suggested: s.suggested, reason: s.reason })),
        };
        const text = data.suppliers.length
          ? data.suppliers
              .map((g) => `${quoteValue(g.supplier)} (${g.reason}):\n${g.lines.map((l) => `- ${l.sku} ${quoteValue(l.name)}: ${l.reason}`).join("\n")}`)
              .join("\n") +
            (data.no_supplier_set.length ? `\nNo supplier set (can't be drafted): ${data.no_supplier_set.map((l) => l.sku).join(", ")}.` : "") +
            "\nNothing is ordered yet: draft_purchase_order makes a supplier's draft."
          : data.no_supplier_set.length
            ? `Only items with no supplier set need reordering: ${data.no_supplier_set.map((l) => l.sku).join(", ")}. An admin can set one with save_product.`
            : "Nothing needs reordering right now.";
        // Business outcome (OBSERVABILITY.md): how much each review proposes,
        // so a pilot can compare reviews shown with drafts made from them.
        logEvent(tenant, "reorder_review_shown", { suppliers: data.suppliers.length, lines: data.suppliers.reduce((n, g) => n + g.lines.length, 0), value: Math.round(data.suppliers.reduce((n, g) => n + g.total, 0)) });
        return { content: [{ type: "text", text }], structuredContent: data };
      } catch (error) {
        if (error instanceof Refused) return fail(error.message);
        return databaseUnavailable("review_reorders", tenant, error);
      }
    },
  );

  // --------------------------------------------------------------- draft
  server.registerTool(
    "draft_purchase_order",
    {
      title: "Draft a purchase order",
      description:
        "Draft a PO, add to the order, order these from a supplier: puts items on the supplier's open draft purchase order (one draft per supplier; drafting again adds to it). " +
        "Each line's qty is the TOTAL wanted on the draft, not an increase; qty 0 takes the line off. Every item must be on that supplier's price list. Nothing is sent: the draft is submitted next.",
      inputSchema: z.object({
        supplier: z.string().trim().min(1).max(120).describe("The supplier's name (or words from it)."),
        lines: z
          .array(z.object({ sku: SKU, qty: z.number().int().min(0).max(1_000_000).describe("Total units wanted on the draft; 0 removes the line.") }))
          .min(1)
          .max(100),
      }),
      outputSchema: poOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: poCard,
    },
    async ({ supplier, lines }) => {
      const skus = lines.map((l) => l.sku.toLowerCase());
      const repeated = skus.find((s, i) => skus.indexOf(s) !== i);
      if (repeated) return fail(`${repeated.toUpperCase()} appears twice. Give each SKU once, with the total quantity wanted.`);
      try {
        const view = await forTenant(tenant, "write", async (tx) => {
          const s = await findSupplier(tx, supplier);
          if (s.kind === "none") throw new Refused(notFound("supplier", supplier));
          if (s.kind === "many") throw new Refused(pickOne("supplier", supplier, s.candidates.map((c) => ({ label: c.name }))));
          const supplierId = s.item.supplierId;
          const known = await tx.query<{ sku: string; product_id: number; sold: boolean }>(
            `SELECT p.sku, p.product_id, EXISTS (SELECT 1 FROM supplier_items si WHERE si.org_id = p.org_id AND si.supplier_id = $3 AND si.product_id = p.product_id) AS sold
               FROM products p WHERE p.org_id = $1 AND lower(p.sku) = ANY($2::text[])`,
            [tx.orgId, skus, supplierId],
          );
          const bySku = new Map(known.map((k) => [k.sku.toLowerCase(), k]));
          const unknown = lines.filter((l) => !bySku.has(l.sku.toLowerCase())).map((l) => l.sku);
          const notSold = lines.filter((l) => bySku.get(l.sku.toLowerCase())?.sold === false).map((l) => l.sku);
          if (unknown.length) throw new Refused(`No product with SKU ${unknown.join(", ")}. Nothing was changed. check_stock finds SKUs.`);
          if (notSold.length) throw new Refused(`${quoteValue(s.item.name)} doesn't sell ${notSold.join(", ")} (not on their price list). Nothing was changed.`);
          // One draft per supplier: take the open one, or make it. ON CONFLICT
          // names the partial unique index, so two people drafting at once
          // end up on the same draft instead of one getting an error.
          await tx.query(
            `INSERT INTO purchase_orders (org_id, supplier_id, status, created_by) VALUES ($1, $2, 'draft', $3)
             ON CONFLICT (org_id, supplier_id) WHERE status = 'draft' DO NOTHING`,
            [tx.orgId, supplierId, tenant.userId],
          );
          const poId = (await openDraftId(tx, supplierId))!;
          for (const l of lines) await setDraftLine(tx, poId, supplierId, bySku.get(l.sku.toLowerCase())!.product_id, l.qty);
          await touchPo(tx, poId, tenant.userId);
          return viewIn(tx, await poNumberOf(tx, poId));
        });
        logEvent(tenant, "po_drafted", { lines: lines.length });
        return { content: [{ type: "text", text: describe(view, "Draft saved:") }], structuredContent: { po: view } };
      } catch (error) {
        if (error instanceof Refused) return fail(error.message);
        return databaseUnavailable("draft_purchase_order", tenant, error);
      }
    },
  );

  // -------------------------------------------------------------- submit
  server.registerTool(
    "submit_purchase_order",
    {
      title: "Submit a purchase order",
      description:
        "Submit a PO, it's ready, done drafting: submits a draft purchase order. At or under the company's approval limit it is approved at once and can be sent; above it, it waits for an admin's approval.",
      inputSchema: z.object({ po_number: PO_NUMBER }),
      outputSchema: poOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: poCard,
    },
    async ({ po_number }) => {
      try {
        const { view, reason } = await forTenant(tenant, "write", async (tx) => {
          const { po, d, settings } = await decided(tx, po_number, "submit");
          if (!d.ok) throw new Refused("unreachable");
          await tx.query(
            `UPDATE purchase_orders SET status = $3, reject_reason = NULL, updated_at = now(), submitted_by = $4,
                    approved_by = CASE WHEN $3 = 'approved' THEN 'auto:within-limit' END,
                    approved_at = CASE WHEN $3 = 'approved' THEN now() END
              WHERE org_id = $1 AND po_id = $2`,
            [tx.orgId, po.poId, d.to, tenant.userId],
          );
          await touchPo(tx, po.poId, tenant.userId);
          return { view: await viewIn(tx, po.poNumber, settings.approvalLimit), reason: d.reason };
        });
        logEvent(tenant, "po_submitted", { to: view.status });
        return { content: [{ type: "text", text: `${describe(view, "Submitted:")}\nWhy: ${reason}.` }], structuredContent: { po: view } };
      } catch (error) {
        if (error instanceof Refused) return fail(error.message);
        return databaseUnavailable("submit_purchase_order", tenant, error);
      }
    },
  );

  // ------------------------------------------------------- approve/reject
  server.registerTool(
    "approve_purchase_order",
    {
      title: "Approve or reject a purchase order",
      description:
        "Approve a PO, reject a PO, sign off on an order: an admin approves a submitted purchase order (over the approval limit, the server asks the user to confirm first), " +
        "or rejects it back to a draft with a reason the creator sees. Nobody approves their own PO above the limit, except the owner of a company with no other admin. " +
        "Pass confirmation_code only if a previous answer gave you one.",
      inputSchema: z.object({
        po_number: PO_NUMBER,
        decision: z.enum(["approve", "reject"]),
        reason: REASON.optional().describe("Required to reject: why, in a sentence the creator will see."),
        ...confirmFields,
      }),
      outputSchema: poOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      _meta: poCard,
    },
    async ({ po_number, decision, reason, confirmation_code, confirm_text }, ctx) => {
      try {
        // 1. Decide (read only), and ask for a confirmation if the rules say so.
        const first = await forTenant(tenant, "read", async (tx) => {
          const settings = await readSettings(tx);
          const po = await loadPo(tx, po_number);
          if (!po) return { refusal: notFoundPo(po_number) };
          const d = decide(decision, po, actor, await companyFacts(tenant.orgId, settings.approvalLimit, actor, { tx, supplierId: po.supplierId, poId: po.poId }), { reason });
          return { po, d, settings };
        });
        if ("refusal" in first) return fail(first.refusal!);
        if (!first.d.ok) return fail(first.d.reason);
        if (first.d.confirm) {
          // Sealed to the version and total the question shows (review round
          // 3): a PO rejected, raised and resubmitted inside the 5 minutes
          // is a different version, so the old "yes" no longer matches.
          const asked = await confirmFirst(ctx, tenant, confirmations, "approve_purchase_order", { po_number, decision, reason, version: first.po.version, total: first.po.total }, { confirmation_code, confirm_text }, {
            summary: `Approve ${first.po.poNumber} to the supplier ${quoteValue(first.po.supplier)} for ${first.po.total.toFixed(2)} (${first.po.lineCount} lines): ${first.d.reason}. It can then be sent.`,
          });
          if (!asked.go) return asked.reply;
        }
        // 2. Decide again, locked, and write.
        let waitedHours: number | null = null;
        const { view, merged } = await forTenant(tenant, "write", async (tx) => {
          const { po, d, settings } = await decided(tx, po_number, decision, { reason });
          if (!d.ok) throw new Refused("unreachable");
          if (po.version !== first.po.version) throw new Refused(`${po.poNumber} changed since it was shown (its lines or status moved on). Nothing was approved or rejected: look at it again with track_purchase_orders, then decide.`);
          if (decision === "approve") {
            // How long it waited for a manager (since it was last changed,
            // i.e. submitted): the approval lead time a pilot measures.
            const [w] = await tx.query<{ hours: number }>("SELECT round(extract(epoch FROM now() - updated_at) / 3600, 1)::float AS hours FROM purchase_orders WHERE org_id = $1 AND po_id = $2", [tx.orgId, po.poId]);
            waitedHours = w?.hours ?? null;
            await tx.query("UPDATE purchase_orders SET status = 'approved', approved_by = $3, approved_at = now(), updated_at = now() WHERE org_id = $1 AND po_id = $2", [
              tx.orgId,
              po.poId,
              tenant.userId,
            ]);
            return { view: await viewIn(tx, po.poNumber, settings.approvalLimit), merged: null };
          }
          // Reject: back to a draft. If the supplier already has a NEWER open
          // draft (one draft per supplier), its lines are merged into that
          // draft, quantities summed, and this PO is closed "merged into
          // PO-x" (Claude's pick, NOTES.md), so nothing anyone added is lost.
          const other = await openDraftId(tx, po.supplierId);
          if (other === null) {
            await tx.query("UPDATE purchase_orders SET status = 'draft', reject_reason = $3, approved_by = NULL, approved_at = NULL, version = version + 1, updated_at = now() WHERE org_id = $1 AND po_id = $2", [
              tx.orgId,
              po.poId,
              reason,
            ]);
            return { view: await viewIn(tx, po.poNumber, settings.approvalLimit), merged: null };
          }
          const into = await poNumberOf(tx, other);
          await tx.query(
            `INSERT INTO purchase_order_lines (org_id, po_id, product_id, supplier_id, qty_ordered, unit_cost)
             SELECT org_id, $3, product_id, supplier_id, qty_ordered, unit_cost FROM purchase_order_lines WHERE org_id = $1 AND po_id = $2
             ON CONFLICT (org_id, po_id, product_id) DO UPDATE SET qty_ordered = purchase_order_lines.qty_ordered + EXCLUDED.qty_ordered`,
            [tx.orgId, po.poId, other],
          );
          // The people who made the rejected PO made these lines too.
          await tx.query(
            "INSERT INTO po_contributors (org_id, po_id, user_id) SELECT org_id, $3, user_id FROM po_contributors WHERE org_id = $1 AND po_id = $2 ON CONFLICT DO NOTHING",
            [tx.orgId, po.poId, other],
          );
          await tx.query("UPDATE purchase_orders SET version = version + 1 WHERE org_id = $1 AND po_id = $2", [tx.orgId, other]);
          await tx.query("UPDATE purchase_orders SET status = 'cancelled', reject_reason = $3, closed_reason = $4, updated_at = now() WHERE org_id = $1 AND po_id = $2", [
            tx.orgId,
            po.poId,
            reason,
            `merged into ${into} after it was rejected`,
          ]);
          return { view: await viewIn(tx, into, settings.approvalLimit), merged: po.poNumber };
        });
        logEvent(tenant, decision === "approve" ? "po_approved" : "po_rejected", { merged: merged !== null, waitedHours, total: Math.round(view.total) });
        const lead = decision === "approve" ? "Approved:" : merged ? `Rejected ${merged}; its lines were added to the supplier's open draft:` : "Rejected, back to a draft:";
        return { content: [{ type: "text", text: describe(view, lead) }], structuredContent: { po: view } };
      } catch (error) {
        if (error instanceof Refused) return fail(error.message);
        return databaseUnavailable("approve_purchase_order", tenant, error);
      }
    },
  );

  // ---------------------------------------------------------------- send
  server.registerTool(
    "send_purchase_order",
    {
      title: "Send a purchase order",
      description:
        "Send a PO, mark it sent, it went to the supplier: marks an approved purchase order as sent, sets today as the sent date and the expected date from the supplier's lead time, " +
        "and returns the link to the printable PO (a signed-in page) to send the supplier. Stockroom doesn't email suppliers. Calling it again on a sent PO changes nothing.",
      inputSchema: z.object({ po_number: PO_NUMBER }),
      outputSchema: poOutput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: poCard,
    },
    async ({ po_number }) => {
      try {
        const { view, again } = await forTenant(tenant, "write", async (tx) => {
          const existing = await loadPo(tx, po_number, { lock: true });
          if (existing && ["sent", "partly_received", "received"].includes(existing.status)) return { view: await viewIn(tx, existing.poNumber), again: true };
          const { po, d, settings } = await decided(tx, po_number, "send");
          if (!d.ok) throw new Refused("unreachable");
          const on = today();
          await tx.query("UPDATE purchase_orders SET status = 'sent', sent_at = now(), expected_on = $3::date, updated_at = now() WHERE org_id = $1 AND po_id = $2", [
            tx.orgId,
            po.poId,
            expectedOn(on, po.leadTimeDays),
          ]);
          return { view: await viewIn(tx, po.poNumber, settings.approvalLimit), again: false };
        });
        if (!again) logEvent(tenant, "po_sent", {});
        const text = `${describe(view, again ? "Already sent, nothing changed:" : "Sent:")}${view.print_url ? `\nPrintable PO for the supplier (signed-in page): ${view.print_url}` : ""}`;
        return { content: [{ type: "text", text }], structuredContent: { po: view } };
      } catch (error) {
        if (error instanceof Refused) return fail(error.message);
        return databaseUnavailable("send_purchase_order", tenant, error);
      }
    },
  );

  // --------------------------------------------------------------- track
  server.registerTool(
    "track_purchase_orders",
    {
      title: "Track purchase orders",
      description:
        "Where is my order, what's late, open POs, what's waiting for approval: lists purchase orders (open, late or all), newest first, or one PO in full by its number. " +
        "Late means sent or part-received and past its expected date.",
      inputSchema: z.object({
        status: z.enum(["open", "late", "all"]).default("open"),
        supplier: z.string().trim().min(1).max(120).optional().describe("Only this supplier (name or words from it)."),
        po_number: PO_NUMBER.optional().describe("One PO, in full."),
      }),
      outputSchema: z.object({
        orders: z.array(z.object({ po_number: z.string(), supplier: z.string(), status: z.string(), late: z.boolean(), expected_on: z.string().nullable(), total: z.number(), lines: z.number() })),
        po: poShape.optional(),
      }),
      annotations: readOnly,
      _meta: poCard,
    },
    async ({ status, supplier, po_number }) => {
      try {
        const out = await forTenant(tenant, "read", async (tx) => {
          if (po_number) {
            if (!(await loadPo(tx, po_number))) throw new Refused(notFoundPo(po_number));
            const view = await viewIn(tx, po_number);
            return { orders: [], po: view };
          }
          let supplierId: number | null = null;
          if (supplier) {
            const s = await findSupplier(tx, supplier);
            if (s.kind === "none") throw new Refused(notFound("supplier", supplier));
            if (s.kind === "many") throw new Refused(pickOne("supplier", supplier, s.candidates.map((c) => ({ label: c.name }))));
            supplierId = s.item.supplierId;
          }
          const rows = await tx.query<{ po_number: string; supplier: string; status: Po["status"]; expected_on: string | null; total: number; lines: number }>(
            `SELECT o.po_number, s.name AS supplier, o.status, to_char(o.expected_on, 'YYYY-MM-DD') AS expected_on,
                    coalesce(sum(l.qty_ordered * l.unit_cost), 0)::float8 AS total, count(l.product_id)::int AS lines
               FROM purchase_orders o
               JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
               LEFT JOIN purchase_order_lines l ON l.org_id = o.org_id AND l.po_id = o.po_id
              WHERE o.org_id = $1 AND ($2::int IS NULL OR o.supplier_id = $2)
                AND ($3::text = 'all' OR o.status IN ('draft', 'submitted', 'approved', 'sent', 'partly_received'))
                -- Late is filtered HERE, before the limit, oldest due first
                -- (review round 3: filtering the 200 newest lost the oldest
                -- late orders). The same rule as isLate() in rules.ts.
                AND ($3::text <> 'late' OR (o.status IN ('sent', 'partly_received') AND o.expected_on < $4::date))
              GROUP BY o.org_id, o.po_id, s.name
              ORDER BY CASE WHEN $3::text = 'late' THEN o.expected_on END ASC NULLS LAST, o.po_id DESC LIMIT 200`,
            [tx.orgId, supplierId, status, today()],
          );
          const on = today();
          const orders = rows
            .map((r) => ({ ...r, total: Math.round(r.total * 100) / 100, late: isLate({ status: r.status, expectedOn: r.expected_on }, on) }))
            .filter((r) => status !== "late" || r.late)
            .slice(0, 50);
          return { orders };
        });
        if ("po" in out && out.po) return { content: [{ type: "text", text: describe(out.po) }], structuredContent: out };
        const text = out.orders.length
          ? out.orders.map((o) => `- ${o.po_number} ${quoteValue(o.supplier)}: ${o.status.replace("_", " ")}, total ${o.total.toFixed(2)}${o.expected_on ? `, due ${o.expected_on}` : ""}${o.late ? " (LATE)" : ""}`).join("\n")
          : status === "late"
            ? "No purchase order is late."
            : "No purchase orders match.";
        return { content: [{ type: "text", text }], structuredContent: out };
      } catch (error) {
        if (error instanceof Refused) return fail(error.message);
        return databaseUnavailable("track_purchase_orders", tenant, error);
      }
    },
  );

  // ------------------------------------------------------------- receive
  server.registerTool(
    "receive_delivery",
    {
      title: "Receive a delivery",
      description:
        "Receive a delivery, the truck came, goods arrived, book in a packing slip: records what arrived against a sent purchase order, by the supplier's packing-slip number, and adds it to stock. " +
        "The same slip recorded twice changes nothing. More than ordered is accepted and noted. An admin can close a PO short (stop waiting for the rest) with close_short and a note saying why.",
      inputSchema: z.object({
        po_number: PO_NUMBER,
        slip_number: plainLine(40).describe("The supplier's packing-slip number."),
        lines: z.array(z.object({ sku: SKU, qty: z.number().int().min(0).max(1_000_000) })).max(100).default([]).describe("What arrived, per SKU."),
        note: deliveryNote.optional().describe('Anything about the delivery, such as "2 boxes crushed". Required with close_short.'),
        close_short: z.boolean().default(false).describe("Admins only: the rest will not come; close the PO now."),
      }),
      outputSchema: poOutput.extend({ already_recorded: z.boolean(), notes: z.array(z.string()) }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: poCard,
    },
    async ({ po_number, slip_number, lines, note, close_short }) => {
      if (!lines.some((l) => l.qty > 0) && !close_short) return fail("Nothing to receive: give at least one line with a quantity above 0.");
      // One line per SKU (Codex review): two lines for the same SKU would add
      // both to the PO but only one movement (the ledger keeps a source once).
      const received = lines.map((l) => l.sku.toLowerCase());
      const twice = received.find((s, i) => received.indexOf(s) !== i);
      if (twice) return fail(`${twice.toUpperCase()} appears twice. Give each SKU once, with the total that arrived.`);
      try {
        const out = await forTenant(tenant, "write", async (tx) => {
          const existing = await loadPo(tx, po_number, { lock: true });
          if (!existing) throw new Refused(notFoundPo(po_number));
          const [seen] = await tx.query("SELECT 1 FROM deliveries WHERE org_id = $1 AND po_id = $2 AND slip_number = $3", [tx.orgId, existing.poId, slip_number]);
          if (seen) return { view: await viewIn(tx, existing.poNumber), already: true, notes: [] as string[] };
          const byS = new Map(existing.lines.map((l) => [l.sku.toLowerCase(), l]));
          const notOnPo = lines.filter((l) => !byS.has(l.sku.toLowerCase())).map((l) => l.sku);
          if (notOnPo.length) throw new Refused(`${notOnPo.join(", ")} ${notOnPo.length === 1 ? "is" : "are"} not on ${existing.poNumber}. Nothing was recorded.`);
          const arriving = lines.filter((l) => l.qty > 0);
          const plan = planReceipt(
            existing.lines.map((l) => ({ sku: l.sku, ordered: l.qtyOrdered, receivedBefore: l.qtyReceived, receivingNow: arriving.filter((a) => a.sku.toLowerCase() === l.sku.toLowerCase()).reduce((n, a) => n + a.qty, 0) })),
          );
          const notes = [...plan.notes];
          let status = existing.status;
          if (arriving.length) {
            const { po, d } = await decided(tx, po_number, "receive", { allLinesFull: plan.allLinesFull });
            if (!d.ok) throw new Refused("unreachable");
            await tx.query("INSERT INTO deliveries (org_id, po_id, slip_number, received_by, note) VALUES ($1, $2, $3, $4, $5)", [tx.orgId, po.poId, slip_number, tenant.userId, note ?? null]);
            for (const a of arriving) {
              const line = byS.get(a.sku.toLowerCase())!;
              await tx.query("UPDATE purchase_order_lines SET qty_received = qty_received + $4 WHERE org_id = $1 AND po_id = $2 AND product_id = $3", [tx.orgId, po.poId, line.productId, a.qty]);
              const moved = await recordMovement(tx, { productId: line.productId, kind: "received", qty: a.qty, unitCost: line.unitCost, sourceType: "delivery", sourceRef: `${po.poNumber}/${slip_number}`, userId: tenant.userId });
              // The slip was checked above, so a movement already recorded for it
              // means the books and the PO would disagree: roll everything back.
              if (!moved.recorded) throw new Refused(`Slip ${quoteValue(slip_number)} was already booked for ${a.sku}. Nothing was recorded.`);
            }
            status = d.to;
            await tx.query("UPDATE purchase_orders SET status = $3, updated_at = now() WHERE org_id = $1 AND po_id = $2", [tx.orgId, po.poId, status]);
          }
          if (close_short && status !== "received") {
            const { po, d } = await decided(tx, po_number, "close_short", { reason: note });
            if (!d.ok) throw new Refused("unreachable");
            if (!arriving.length) {
              await tx.query("INSERT INTO deliveries (org_id, po_id, slip_number, received_by, note) VALUES ($1, $2, $3, $4, $5)", [tx.orgId, po.poId, slip_number, tenant.userId, note ?? null]);
            }
            await tx.query("UPDATE purchase_orders SET status = 'received', closed_reason = $3, updated_at = now() WHERE org_id = $1 AND po_id = $2", [tx.orgId, po.poId, note]);
            notes.push("Closed short: the rest will not be waited for.");
          }
          return { view: await viewIn(tx, existing.poNumber), already: false, notes };
        });
        if (!out.already) logEvent(tenant, "delivery_received", { lines: lines.length, closeShort: close_short });
        const text = out.already
          ? `Slip ${quoteValue(slip_number)} was already recorded on ${out.view.po_number}; nothing changed.\n${describe(out.view)}`
          : `${describe(out.view, "Received:")}${out.notes.length ? `\n${out.notes.join("\n")}` : ""}${note ? `\n${fence("Delivery note", [{ label: slip_number, value: note }])}` : ""}`;
        return { content: [{ type: "text", text }], structuredContent: { po: out.view, already_recorded: out.already, notes: out.notes } };
      } catch (error) {
        if (error instanceof Refused) return fail(error.message);
        return databaseUnavailable("receive_delivery", tenant, error);
      }
    },
  );

  // -------------------------------------------------------------- cancel
  server.registerTool(
    "cancel_purchase_order",
    {
      title: "Cancel a purchase order",
      description:
        "Cancel a PO, we don't need it, ordered by mistake: an admin cancels a purchase order that has received nothing yet (draft, submitted, approved or sent), with a reason. " +
        "The server asks the user to type the PO number to confirm. It can't be undone; a PO that has received goods can only be closed short (receive_delivery).",
      inputSchema: z.object({ po_number: PO_NUMBER, reason: REASON.describe("Why, in a sentence."), ...confirmFields }),
      outputSchema: poOutput,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      _meta: poCard,
    },
    async ({ po_number, reason, confirmation_code, confirm_text }, ctx) => {
      try {
        const first = await forTenant(tenant, "read", async (tx) => {
          const settings = await readSettings(tx);
          const po = await loadPo(tx, po_number);
          if (!po) return { refusal: notFoundPo(po_number) };
          return { po, d: decide("cancel", po, actor, await companyFacts(tenant.orgId, settings.approvalLimit, actor), { reason }) };
        });
        if ("refusal" in first) return fail(first.refusal!);
        if (!first.d.ok) return fail(first.d.reason);
        const asked = await confirmFirst(ctx, tenant, confirmations, "cancel_purchase_order", { po_number, reason }, { confirmation_code, confirm_text }, {
          summary: `Cancel ${first.po.poNumber} to the supplier ${quoteValue(first.po.supplier)} (${first.po.status}, total ${first.po.total.toFixed(2)}). It can't be undone.`,
          typed: first.po.poNumber,
        });
        if (!asked.go) return asked.reply;
        const view = await forTenant(tenant, "write", async (tx) => {
          const { po, d } = await decided(tx, po_number, "cancel", { reason });
          if (!d.ok) throw new Refused("unreachable");
          await tx.query("UPDATE purchase_orders SET status = 'cancelled', closed_reason = $3, updated_at = now() WHERE org_id = $1 AND po_id = $2", [tx.orgId, po.poId, reason]);
          return viewIn(tx, po.poNumber);
        });
        logEvent(tenant, "po_cancelled", {});
        return { content: [{ type: "text", text: describe(view, "Cancelled:") }], structuredContent: { po: view } };
      } catch (error) {
        if (error instanceof Refused) return fail(error.message);
        return databaseUnavailable("cancel_purchase_order", tenant, error);
      }
    },
  );
}
