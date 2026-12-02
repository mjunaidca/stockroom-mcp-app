// Step 21: reading and writing purchase orders. Every function runs inside
// the caller's forTenant transaction (row-level security plus org_id = $1).
// What a PO may DO is never decided here: that is rules.ts (decide()).
import { env } from "cloudflare:workers";
import { countOtherAdmins } from "../../platform/company";
import type { TenantTx } from "../../platform/db";
import { atLeast, type Role } from "../../platform/tenant";
import { AUTO_APPROVAL_WINDOW_DAYS, decide, isLate, type CompanyFacts, type PoAction, type PoFacts, type PoStatus } from "./rules";

export interface PoLine {
  productId: number;
  sku: string;
  name: string;
  qtyOrdered: number;
  qtyReceived: number;
  unitCost: number;
}

export interface Po extends PoFacts {
  poId: number;
  supplierId: number;
  supplier: string;
  leadTimeDays: number;
  // Goes up on every change to its lines or status (review round 3).
  version: number;
  createdAt: string;
  sentAt: string | null;
  expectedOn: string | null;
  closedReason: string | null;
  rejectReason: string | null;
  lines: PoLine[];
}

// Today in the company's day. v1 uses UTC for every company (a known limit,
// NOTES.md): a PO due "today" in Karachi is late a few hours later than
// Karachi thinks.
export const today = (now = new Date()) => now.toISOString().slice(0, 10);

export async function loadPo(tx: TenantTx, poNumber: string, opts: { lock?: boolean } = {}): Promise<Po | null> {
  const [head] = await tx.query<{
    po_id: number;
    po_number: string;
    supplier_id: number;
    supplier: string;
    lead_time_days: number;
    status: PoStatus;
    created_by: string;
    submitted_by: string | null;
    version: number;
    created_at: string;
    sent_at: string | null;
    expected_on: string | null;
    closed_reason: string | null;
    reject_reason: string | null;
  }>(
    `SELECT o.po_id, o.po_number, o.supplier_id, s.name AS supplier, s.lead_time_days, o.status, o.created_by, o.submitted_by, o.version,
            to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS created_at,
            to_char(o.sent_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS sent_at,
            to_char(o.expected_on, 'YYYY-MM-DD') AS expected_on, o.closed_reason, o.reject_reason
       FROM purchase_orders o JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
      WHERE o.org_id = $1 AND upper(o.po_number) = upper($2)
      ${opts.lock ? "FOR UPDATE OF o" : ""}`,
    [tx.orgId, poNumber.trim()],
  );
  if (!head) return null;
  const lines = await tx.query<{ product_id: number; sku: string; name: string; qty_ordered: number; qty_received: number; unit_cost: number }>(
    `SELECT l.product_id, p.sku, p.name, l.qty_ordered, l.qty_received, l.unit_cost::float8 AS unit_cost
       FROM purchase_order_lines l JOIN products p ON p.org_id = l.org_id AND p.product_id = l.product_id
      WHERE l.org_id = $1 AND l.po_id = $2 ORDER BY p.sku`,
    [tx.orgId, head.po_id],
  );
  const contributors = (await tx.query<{ user_id: string }>("SELECT user_id FROM po_contributors WHERE org_id = $1 AND po_id = $2", [tx.orgId, head.po_id])).map((r) => r.user_id);
  const mapped = lines.map((l) => ({ productId: l.product_id, sku: l.sku, name: l.name, qtyOrdered: l.qty_ordered, qtyReceived: l.qty_received, unitCost: l.unit_cost }));
  return {
    poId: head.po_id,
    poNumber: head.po_number,
    supplierId: head.supplier_id,
    supplier: head.supplier,
    leadTimeDays: head.lead_time_days,
    status: head.status,
    createdBy: head.created_by,
    submittedBy: head.submitted_by,
    contributors,
    version: head.version,
    createdAt: head.created_at,
    sentAt: head.sent_at,
    expectedOn: head.expected_on,
    closedReason: head.closed_reason,
    rejectReason: head.reject_reason,
    lines: mapped,
    lineCount: mapped.length,
    total: Math.round(mapped.reduce((sum, l) => sum + l.qtyOrdered * l.unitCost, 0) * 100) / 100,
    received: mapped.reduce((sum, l) => sum + l.qtyReceived, 0),
  };
}

// The open draft for a supplier, if there is one (at most one: the partial
// unique index purchase_orders_one_draft).
export async function openDraftId(tx: TenantTx, supplierId: number): Promise<number | null> {
  const [row] = await tx.query<{ po_id: number }>("SELECT po_id FROM purchase_orders WHERE org_id = $1 AND supplier_id = $2 AND status = 'draft'", [tx.orgId, supplierId]);
  return row?.po_id ?? null;
}

export async function poNumberOf(tx: TenantTx, poId: number): Promise<string> {
  const [row] = await tx.query<{ po_number: string }>("SELECT po_number FROM purchase_orders WHERE org_id = $1 AND po_id = $2", [tx.orgId, poId]);
  return row!.po_number;
}

// Sets a line to exactly this quantity (0 removes it): calling it twice with
// the same numbers leaves the same draft (idempotent). The cost is copied
// from the supplier's price list now: the PO records what was agreed.
export async function setDraftLine(tx: TenantTx, poId: number, supplierId: number, productId: number, qty: number): Promise<void> {
  if (qty === 0) {
    await tx.query("DELETE FROM purchase_order_lines WHERE org_id = $1 AND po_id = $2 AND product_id = $3", [tx.orgId, poId, productId]);
    return;
  }
  await tx.query(
    `INSERT INTO purchase_order_lines (org_id, po_id, product_id, supplier_id, qty_ordered, unit_cost)
     SELECT $1, $2, $3, $4, $5, si.unit_cost FROM supplier_items si
      WHERE si.org_id = $1 AND si.supplier_id = $4 AND si.product_id = $3
     ON CONFLICT (org_id, po_id, product_id) DO UPDATE SET qty_ordered = EXCLUDED.qty_ordered, unit_cost = EXCLUDED.unit_cost`,
    [tx.orgId, poId, productId, supplierId, qty],
  );
}

// What the rules need to know about the company: its approval limit (read
// in the caller's transaction) and whether anyone besides the actor could
// approve (D1, fresh).
export async function companyFacts(orgId: string, approvalLimit: number, actor: { userId: string }, week?: { tx: TenantTx; supplierId: number; poId: number }): Promise<CompanyFacts> {
  const facts: CompanyFacts = { approvalLimit, otherAdmins: await countOtherAdmins(orgId, actor.userId) };
  if (week) facts.recentAutoApproved = await recentAutoApproved(week.tx, week.supplierId, week.poId);
  return facts;
}

// The supplier's orders approved WITHOUT a manager in the last 7 days (not
// this one, and not cancelled): splitting a big order into small ones adds
// up here (review round 3).
export async function recentAutoApproved(tx: TenantTx, supplierId: number, exceptPoId: number): Promise<{ total: number; poNumbers: string[] }> {
  const rows = await tx.query<{ po_number: string; total: number }>(
    `SELECT o.po_number, coalesce(sum(l.qty_ordered * l.unit_cost), 0)::float8 AS total
       FROM purchase_orders o JOIN purchase_order_lines l ON l.org_id = o.org_id AND l.po_id = o.po_id
      WHERE o.org_id = $1 AND o.supplier_id = $2 AND o.po_id <> $3 AND o.approved_by = 'auto:within-limit'
        AND o.status <> 'cancelled' AND o.approved_at > now() - make_interval(days => $4)
      GROUP BY o.org_id, o.po_id, o.po_number ORDER BY o.po_id`,
    [tx.orgId, supplierId, exceptPoId, AUTO_APPROVAL_WINDOW_DAYS],
  );
  return { total: Math.round(rows.reduce((n, r) => n + r.total, 0) * 100) / 100, poNumbers: rows.map((r) => r.po_number) };
}

// Who touched a PO (review round 3): drafting lines or submitting it adds
// the person; the version goes up on every change, so a confirmation sealed
// to an older version no longer matches.
export async function touchPo(tx: TenantTx, poId: number, userId: string): Promise<void> {
  await tx.query("INSERT INTO po_contributors (org_id, po_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [tx.orgId, poId, userId]);
  await tx.query("UPDATE purchase_orders SET version = version + 1 WHERE org_id = $1 AND po_id = $2", [tx.orgId, poId]);
}

// ---------------------------------------------------------- what tools return

export interface PoView {
  po_number: string;
  supplier: string;
  status: PoStatus;
  late: boolean;
  created_on: string;
  sent_on: string | null;
  expected_on: string | null;
  total: number;
  reject_reason: string | null;
  closed_reason: string | null;
  lines: { sku: string; name: string; qty_ordered: number; qty_received: number; unit_cost: number }[];
  actions: ("submit" | "approve" | "reject" | "send")[];
  print_url: string | null;
}

// The buttons the PO card may show this person: only moves the rules allow
// from this status for this role (the same decide() every tool asks).
export function actionsFor(po: Po, actor: { userId: string; role: Role }, company: CompanyFacts): PoView["actions"] {
  const role = actor.role;
  const can = (a: PoAction) => decide(a, po, { userId: actor.userId, role }, company, { reason: "x", allLinesFull: false }).ok;
  return (["submit", "approve", "reject", "send"] as const).filter((a) => (a === "approve" || a === "reject" ? atLeast(role, "admin") && can(a) : can(a)));
}

export const printUrl = (orgId: string, poNumber: string) => {
  const url = new URL(`/po/${encodeURIComponent(poNumber)}`, env.BETTER_AUTH_URL);
  url.searchParams.set("company", orgId);
  return url.toString();
};

export function poView(po: Po, orgId: string, actor: { userId: string; role: Role }, company: CompanyFacts, on = today()): PoView {
  return {
    po_number: po.poNumber,
    supplier: po.supplier,
    status: po.status,
    late: isLate(po, on),
    created_on: po.createdAt,
    sent_on: po.sentAt,
    expected_on: po.expectedOn,
    total: po.total,
    reject_reason: po.rejectReason,
    closed_reason: po.closedReason,
    lines: po.lines.slice(0, 50).map((l) => ({ sku: l.sku, name: l.name, qty_ordered: l.qtyOrdered, qty_received: l.qtyReceived, unit_cost: l.unitCost })),
    actions: actionsFor(po, actor, company),
    print_url: ["approved", "sent", "partly_received", "received"].includes(po.status) ? printUrl(orgId, po.poNumber) : null,
  };
}
