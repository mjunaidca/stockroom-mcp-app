// Step 21: the stock tools (SPEC.md 5): check_stock, adjust_stock, save_product.
// Registered for ONE caller: `tenant` comes from the verified token, and its
// role was read from the database on this request.
//
// Every tool here is thin: read the facts in a forTenant transaction, ask the
// rules (./rules.ts), act on the answer, and return the rule's reason in the
// reply so the model can explain it.
import type { McpServer, RequestStateCodec } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../../platform/db";
import { confirmFields, confirmFirst, type Sealed } from "../../platform/confirm";
import { adminOnly, databaseUnavailable, readOnly } from "../../platform/server";
import { readSettings } from "../../platform/settings";
import { lockPlan, withinLimit } from "../../platform/billing/limits";
import { countStocked } from "../limits";
import { atLeast, logEvent, type TenantContext } from "../../platform/tenant";
import { fence, plainLine, quoteValue } from "../../platform/untrusted";
import { findProduct, findProducts, findSupplier, notFound, pickOne } from "../catalog";
import { widget } from "../widgets";
import { recentManualChanges, recordCount, recordMovement, stockFacts, type StockRow } from "./queries";
import { ADJUST_REASONS, available, checkAdjustReason, checkNotBelowZero, needsReorder, staffMayAdjust } from "./rules";

const SKU = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/, "A SKU: letters, digits and . _ / -, up to 40.");
const UNITS = ["each", "box", "pack", "pair", "set", "roll", "ft", "m", "kg", "lb", "gal", "l"] as const;
export const MAX_ROWS = 50;

// A refusal decided inside a write transaction: thrown so everything the
// transaction did so far rolls back, then shown as a plain tool error.
class Refused extends Error {}

const stockItem = z.object({
  sku: z.string(),
  name: z.string(),
  unit: z.string(),
  bin: z.string().nullable(),
  on_hand: z.number(),
  on_order: z.number(),
  in_draft: z.number(),
  available: z.number(),
  next_expected: z.string().nullable().describe("The earliest date an open PO for it is due, YYYY-MM-DD."),
  reorder_point: z.number(),
  low: z.boolean().describe("Needs reorder: available is at or under the reorder point."),
  count_needed: z.boolean().describe("Someone should count this shelf (it went below zero, or a manager asked)."),
  preferred_supplier: z.string().nullable(),
  // The acceptance run (CLIENT.md test 4) found "what does Summit charge
  // now?" had no answer: the cost lived only in the reorder review.
  unit_cost: z.number().nullable().describe("The preferred supplier's current cost per unit, from its price list; null if none."),
  pack_size: z.number().describe("The preferred supplier's pack size (orders round up to it)."),
});
type StockItem = z.infer<typeof stockItem>;

const toItem = (r: StockRow): StockItem => ({
  sku: r.sku,
  name: r.name,
  unit: r.unit,
  bin: r.bin,
  on_hand: r.onHand,
  on_order: r.onOrder,
  in_draft: r.inDraft,
  available: available(r),
  next_expected: r.nextExpected,
  reorder_point: r.reorderPoint,
  low: needsReorder(r),
  count_needed: r.countNeeded,
  preferred_supplier: r.supplier?.name ?? null,
  unit_cost: r.unitCost,
  pack_size: r.packSize,
});

const line = (i: StockItem) =>
  `- ${i.sku} ${quoteValue(i.name)}: ${i.on_hand} on hand, ${i.on_order} on order` +
  (i.next_expected ? ` (due ${i.next_expected})` : "") +
  (i.unit_cost !== null && i.preferred_supplier ? `, ${i.unit_cost.toFixed(2)} each from ${quoteValue(i.preferred_supplier)}${i.pack_size > 1 ? ` (pack of ${i.pack_size})` : ""}` : "") +
  (i.in_draft ? `, ${i.in_draft} on a draft` : "") +
  (i.low ? `, LOW (reorder point ${i.reorder_point})` : "") +
  (i.count_needed ? ", count needed" : "");

export function registerStockTools(server: McpServer, tenant: TenantContext, confirmations: RequestStateCodec<Sealed>): void {
  server.registerTool(
    "check_stock",
    {
      title: "Check stock",
      description:
        "Check stock, how many, is it in, when is it coming, what does it cost: shows on hand, on order, the next expected delivery date, whether it is low, and the preferred supplier's current cost and pack size, for products named by SKU or by words " +
        '(such as "PEX-ELB-050" or "half inch pex elbow"). With only_low and no query, lists the products that need reordering. ' +
        `Several matches come back as a list; ask the user which one if they meant a single item. At most ${MAX_ROWS} rows.`,
      inputSchema: z.object({
        query: z.string().trim().min(1).max(80).optional().describe("A SKU, or words from the product's name. Leave out to list everything (with only_low: everything low)."),
        only_low: z.boolean().default(false).describe("Only products that need reordering (available at or under the reorder point)."),
        limit: z.number().int().min(1).max(25).default(10).describe("How many rows, 1 to 25. Default 10."),
      }),
      outputSchema: z.object({ items: z.array(stockItem), more: z.boolean().describe("True if more products matched than were returned.") }),
      annotations: readOnly,
      _meta: { ui: { resourceUri: widget("stock-table").uri } },
    },
    async ({ query, only_low, limit }) => {
      try {
        const items = await forTenant(tenant, "read", async (tx) => {
          const ids = query ? (await findProducts(tx, query, 200)).map((p) => p.productId) : undefined;
          if (ids && ids.length === 0) return null;
          return (await stockFacts(tx, { productIds: ids })).map(toItem);
        });
        if (items === null) return { content: [{ type: "text", text: notFound("product", query!) }], structuredContent: { items: [], more: false } };
        const matching = only_low ? items.filter((i) => i.low) : items;
        const shown = matching.slice(0, limit);
        const head = only_low ? `${matching.length} product(s) need reordering` : `${matching.length} product(s) match`;
        const text = shown.length ? `${head}:\n${shown.map(line).join("\n")}${matching.length > shown.length ? `\n(and ${matching.length - shown.length} more; ask for a higher limit or narrow the words)` : ""}` : only_low ? "Nothing needs reordering right now." : `${head}.`;
        return { content: [{ type: "text", text }], structuredContent: { items: shown, more: matching.length > shown.length } };
      } catch (error) {
        return databaseUnavailable("check_stock", tenant, error);
      }
    },
  );

  server.registerTool(
    "adjust_stock",
    {
      title: "Adjust or count stock",
      description:
        "Adjust stock, count the shelf, damaged, lost, found, returned: corrects the stock of one product. " +
        "kind=adjusted: qty is the change (+ found, - damaged/lost/returned_to_supplier), with a reason. kind=counted: qty is what is physically on the shelf; the difference is recorded. " +
        "Staff may make small changes alone; a change over the company's limits needs an admin, who is asked to confirm. Stock never goes below zero by hand. " +
        "Pass confirmation_code only if a previous answer gave you one.",
      inputSchema: z.object({
        sku: SKU.describe("The product's SKU (use check_stock to find it)."),
        kind: z.enum(["adjusted", "counted"]),
        qty: z.number().int().min(-1_000_000).max(1_000_000).describe("adjusted: the change, + or -. counted: the number on the shelf, 0 or more."),
        reason: z.enum(ADJUST_REASONS).optional().describe("Required for adjusted: damaged, lost, found, returned_to_supplier or other."),
        note: plainLine(150).optional().describe("What happened, in a few words. Required with reason other."),
        ...confirmFields,
      }),
      outputSchema: z.object({ sku: z.string(), on_hand_before: z.number(), on_hand: z.number(), change: z.number(), recorded: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ sku, kind, qty, reason, note, confirmation_code, confirm_text }, ctx) => {
      const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
      if (kind === "counted" && qty < 0) return fail("A count is what is on the shelf: 0 or more.");
      if (kind === "adjusted" && !reason) return fail("An adjustment needs a reason: damaged, lost, found, returned_to_supplier or other.");
      try {
        // 1. The facts, and the rules' answer, before asking anyone anything.
        const facts = await forTenant(tenant, "read", async (tx) => {
          const found = await findProduct(tx, sku);
          if (found.kind !== "one" || found.item.sku.toLowerCase() !== sku.toLowerCase()) return null;
          const [row] = await stockFacts(tx, { productIds: [found.item.productId] });
          return { row: row!, settings: await readSettings(tx), recent: await recentManualChanges(tx, found.item.productId, tenant.userId) };
        });
        if (!facts) return fail(notFound("product", sku));
        const { row, settings, recent } = facts;
        const change = kind === "counted" ? qty - row.onHand : qty;
        if (change === 0) {
          if (kind === "adjusted") return fail("An adjustment of 0 changes nothing.");
        }
        if (kind === "adjusted") {
          const fits = checkAdjustReason(qty, reason!, note);
          if (!fits.ok) return fail(fits.reason);
          const floor = checkNotBelowZero(row.onHand, qty);
          if (!floor.ok) return fail(floor.reason);
        }
        const limit = staffMayAdjust({ qty: change, unitCost: row.unitCost, onHand: row.onHand, limits: settings, recent });
        const confirmedByAdmin = !limit.ok;
        // The confirmation is bound to the shelf as the question showed it
        // (`books`): if stock moved before the yes, the code no longer
        // matches and nothing is written (Codex round 2).
        if (!limit.ok) {
          if (!atLeast(tenant.role, "admin")) {
            return fail(`${limit.reason} Ask an admin of your company to make this change.`);
          }
          const decision = await confirmFirst(ctx, tenant, confirmations, "adjust_stock", { sku, kind, qty, reason, note, books: row.onHand }, { confirmation_code, confirm_text }, {
            summary:
              kind === "counted"
                ? `Record a count of ${qty} for ${row.sku} ${quoteValue(row.name)}: the books say ${row.onHand}, so this changes stock by ${change > 0 ? "+" : ""}${change}. ${limit.reason}`
                : `Change the stock of ${row.sku} ${quoteValue(row.name)} by ${qty > 0 ? "+" : ""}${qty} (${reason}${note ? `, note: ${quoteValue(note)}` : ""}), from ${row.onHand} to ${row.onHand + qty}. ${limit.reason}`,
          });
          if (!decision.go) return decision.reply;
        }
        // 2. The change, in one transaction, decided AGAIN on fresh facts:
        // the shelf row is locked, and the settings and cost re-read, so a
        // sale or a lowered limit between the question and the write can't
        // let an oversized change through without an admin (Codex review).
        const result = await forTenant(tenant, "write", async (tx) => {
          await tx.query("SELECT 1 FROM stock_levels WHERE org_id = $1 AND product_id = $2 FOR UPDATE", [tx.orgId, row.productId]);
          const [now] = await stockFacts(tx, { productIds: [row.productId] });
          const nowChange = kind === "counted" ? qty - now!.onHand : qty;
          const nowLimit = staffMayAdjust({ qty: nowChange, unitCost: now!.unitCost, onHand: now!.onHand, limits: await readSettings(tx), recent: await recentManualChanges(tx, row.productId, tenant.userId) });
          if (!nowLimit.ok && !confirmedByAdmin) throw new Refused(`The stock or the company's limits changed while you were asking: ${nowLimit.reason} Ask again.`);
          // And if the shelf moved between reading it in this call and
          // locking it, the confirmed numbers are out of date too.
          if (confirmedByAdmin && now!.onHand !== row.onHand) {
            throw new Refused(`The stock of ${row.sku} changed from ${row.onHand} to ${now!.onHand} since you confirmed, so the change you confirmed is out of date. Nothing was recorded; ask again.`);
          }
          if (kind === "adjusted") {
            const floor = checkNotBelowZero(now!.onHand, qty);
            if (!floor.ok) throw new Refused(floor.reason);
          }
          return kind === "counted"
            ? recordCount(tx, { productId: row.productId, counted: qty, sourceType: "count", userId: tenant.userId })
            : recordMovement(tx, {
                productId: row.productId,
                kind: "adjusted",
                qty,
                reason: note ? `${reason}: ${note}` : reason!,
                sourceType: "manual",
                userId: tenant.userId,
              });
        });
        logEvent(tenant, "stock_adjusted", { kind, change });
        const text =
          kind === "counted"
            ? result.recorded
              ? `Counted ${qty} of ${row.sku}: the books said ${row.onHand}, so ${change > 0 ? "+" : ""}${change} was recorded. On hand is now ${result.onHand}.`
              : `Counted ${qty} of ${row.sku}: it matches the books. Nothing changed${row.countNeeded ? "; the count-needed flag is cleared" : ""}.`
            : `Recorded ${qty > 0 ? "+" : ""}${qty} ${row.sku} (${reason}). On hand: ${row.onHand} -> ${result.onHand}.`;
        return { content: [{ type: "text", text }], structuredContent: { sku: row.sku, on_hand_before: row.onHand, on_hand: result.onHand, change, recorded: result.recorded } };
      } catch (error) {
        if (error instanceof Refused) return fail(error.message);
        return databaseUnavailable("adjust_stock", tenant, error);
      }
    },
  );

  server.registerTool(
    "save_product",
    {
      title: "Add or change a product",
      description:
        "Add a product, change a product, set the reorder point, the supplier or the bin: creates the product if the SKU is new, or updates it. Admins only. " +
        "Give only what changes. preferred_supplier must already sell the item: give supplier_unit_cost (and pack_size) to add it to that supplier's price list at the same time.",
      inputSchema: z.object({
        sku: SKU,
        name: plainLine(120).optional().describe("Required for a new product."),
        unit: z.enum(UNITS).optional(),
        stocked: z.boolean().optional().describe("false = special order only: never suggested for reorder."),
        reorder_point: z.number().int().min(0).max(1_000_000).optional().describe("Reorder when available falls to this. 0 = no reorder point."),
        reorder_qty: z.number().int().min(0).max(1_000_000).optional().describe("How many to order, about (rounded up to whole packs)."),
        preferred_supplier: z.string().trim().min(1).max(120).optional().describe("The supplier's name."),
        supplier_unit_cost: z.number().min(0).max(1_000_000).optional().describe("This item's cost from preferred_supplier, to add or update its price list line."),
        pack_size: z.number().int().min(1).max(100_000).optional().describe("The supplier's pack size for this item. Default 1."),
        bin: plainLine(20).optional().describe('Where it sits, such as "A3-2".'),
      }),
      outputSchema: z.object({ sku: z.string(), created: z.boolean(), reorder_point: z.number(), reorder_qty: z.number(), preferred_supplier: z.string().nullable() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      if (!atLeast(tenant.role, "admin")) return adminOnly("add or change products", tenant.role);
      const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
      if (input.supplier_unit_cost !== undefined && !input.preferred_supplier) return fail("supplier_unit_cost is the cost from preferred_supplier: give the supplier too.");
      try {
        const outcome = await forTenant(tenant, "write", async (tx) => {
          const [existing] = await tx.query<{ product_id: number }>("SELECT product_id FROM products WHERE org_id = $1 AND sku = $2", [tx.orgId, input.sku]);
          if (!existing && !input.name) return { error: `${input.sku} is a new SKU: give its name to create it.` };
          // A new stocked product (or one switched back to stocked) counts
          // against the plan (SPEC.md 7.2), checked with the billing row locked.
          const [was] = existing ? await tx.query<{ stocked: boolean }>("SELECT stocked FROM products WHERE org_id = $1 AND product_id = $2", [tx.orgId, existing.product_id]) : [];
          const becomesStocked = existing ? !was!.stocked && input.stocked === true : input.stocked !== false;
          if (becomesStocked) {
            const fits = withinLimit(await lockPlan(tx), "stocked_products", await countStocked(tx), 1, tx.orgId);
            if (!fits.ok) return { error: fits.reason };
          }
          let supplierId: number | null | undefined;
          let supplierName: string | null = null;
          if (input.preferred_supplier) {
            const s = await findSupplier(tx, input.preferred_supplier);
            if (s.kind === "none") return { error: notFound("supplier", input.preferred_supplier) };
            if (s.kind === "many") return { error: pickOne("supplier", input.preferred_supplier, s.candidates.map((c) => ({ label: c.name }))) };
            supplierId = s.item.supplierId;
            supplierName = s.item.name;
          }
          // Two statements, not one upsert: an INSERT is checked (name NOT
          // NULL) before ON CONFLICT is considered, so an update that leaves
          // the name out would be refused.
          const productId = existing
            ? (
                await tx.query<{ product_id: number }>(
                  `UPDATE products SET name = coalesce($3, name), unit = coalesce($4, unit), stocked = coalesce($5, stocked)
                    WHERE org_id = $1 AND sku = $2 RETURNING product_id`,
                  [tx.orgId, input.sku, input.name ?? null, input.unit ?? null, input.stocked ?? null],
                )
              )[0]!.product_id
            : (
                await tx.query<{ product_id: number }>(
                  `INSERT INTO products (org_id, sku, name, unit, stocked) VALUES ($1, $2, $3, coalesce($4, 'each'), coalesce($5, true)) RETURNING product_id`,
                  [tx.orgId, input.sku, input.name!, input.unit ?? null, input.stocked ?? null],
                )
              )[0]!.product_id;
          if (supplierId !== undefined && input.supplier_unit_cost !== undefined) {
            await tx.query(
              `INSERT INTO supplier_items AS si (org_id, supplier_id, product_id, unit_cost, pack_size) VALUES ($1, $2, $3, $4, coalesce($5, 1))
               ON CONFLICT (org_id, supplier_id, product_id) DO UPDATE SET unit_cost = $4, pack_size = coalesce($5, si.pack_size), updated_at = now()`,
              [tx.orgId, supplierId, productId, input.supplier_unit_cost, input.pack_size ?? null],
            );
          }
          if (supplierId !== undefined) {
            const [sells] = await tx.query("SELECT 1 FROM supplier_items WHERE org_id = $1 AND supplier_id = $2 AND product_id = $3", [tx.orgId, supplierId, productId]);
            if (!sells) {
              // Thrown, not returned: the whole save rolls back.
              throw new Refused(`${supplierName} doesn't sell ${input.sku} yet (it isn't on their price list). Give supplier_unit_cost to add it, or import their price list.`);
            }
          }
          const [settings] = await tx.query<{ reorder_point: number; reorder_qty: number; preferred_supplier_id: number | null }>(
            `INSERT INTO stock_settings AS s (org_id, product_id, reorder_point, reorder_qty, preferred_supplier_id, bin)
             VALUES ($1, $2, coalesce($3, 0), coalesce($4, 0), $5, $6)
             ON CONFLICT (org_id, product_id) DO UPDATE SET
               reorder_point = coalesce($3, s.reorder_point), reorder_qty = coalesce($4, s.reorder_qty),
               preferred_supplier_id = CASE WHEN $7 THEN $5 ELSE s.preferred_supplier_id END,
               bin = coalesce($6, s.bin), updated_at = now()
             RETURNING reorder_point, reorder_qty, preferred_supplier_id`,
            [tx.orgId, productId, input.reorder_point ?? null, input.reorder_qty ?? null, supplierId ?? null, input.bin ?? null, supplierId !== undefined],
          );
          if (!supplierName && settings!.preferred_supplier_id !== null) {
            const [s] = await tx.query<{ name: string }>("SELECT name FROM suppliers WHERE org_id = $1 AND supplier_id = $2", [tx.orgId, settings!.preferred_supplier_id]);
            supplierName = s?.name ?? null;
          }
          return { sku: input.sku, created: !existing, reorder_point: settings!.reorder_point, reorder_qty: settings!.reorder_qty, preferred_supplier: supplierName };
        });
        if ("error" in outcome) return fail(outcome.error!);
        logEvent(tenant, "product_saved", { created: outcome.created });
        const text =
          `${outcome.created ? "Created" : "Updated"} ${outcome.sku}: reorder point ${outcome.reorder_point}, reorder qty ${outcome.reorder_qty}, ` +
          `preferred supplier ${outcome.preferred_supplier ?? "none"}.` +
          (outcome.preferred_supplier ? `\n${fence("Supplier name", [{ label: "preferred_supplier", value: outcome.preferred_supplier }])}` : "");
        return { content: [{ type: "text", text }], structuredContent: outcome };
      } catch (error) {
        if (error instanceof Refused) return fail(error.message);
        return databaseUnavailable("save_product", tenant, error);
      }
    },
  );
}
