// Step 21: the ONE way stock changes. Every tool and background job that moves
// stock (receiving a delivery, the till import, an adjustment, a count) calls
// recordMovement or recordCount, inside the caller's forTenant transaction.
//
// What keeps the numbers right is in the database (0003_inventory.sql):
//   - stock_movements is append-only (no UPDATE or DELETE, not even the owner);
//   - a trigger adds every movement to stock_levels.on_hand in the SAME
//     transaction, so on_hand is always the sum of the movements;
//   - the connector can't write on_hand at all, so no code path can "fix" it
//     by hand and drift away from the ledger.
// This file adds what SQL can't say well: input checks, the idempotent insert
// for queue redelivery, and turning a count into the movement that corrects it.
import { z } from "zod";
import type { TenantTx } from "../../platform/db";
import { ADJUST_WINDOW_HOURS, type ReorderFacts } from "./rules";

export const MOVEMENT_KINDS = ["received", "sold", "adjusted", "counted"] as const;
export const SOURCE_TYPES = ["delivery", "sales_import", "count", "count_import", "manual"] as const;

export const MovementInput = z
  .object({
    productId: z.number().int().positive(),
    kind: z.enum(MOVEMENT_KINDS),
    // Signed: + into stock, - out of it. Never 0 (a movement that moves nothing
    // is noise in the ledger).
    qty: z.number().int().refine((n) => n !== 0, "qty can't be 0").refine((n) => Math.abs(n) <= 1_000_000, "qty is too large"),
    unitCost: z.number().nonnegative().max(1_000_000).optional(),
    reason: z.string().trim().min(1).max(200).optional(),
    sourceType: z.enum(SOURCE_TYPES),
    // The source's own id (a CSV line, a packing slip). With it, the same
    // source recorded twice moves stock once.
    sourceRef: z.string().min(1).max(80).optional(),
    // From the verified caller (TenantContext.userId), never from tool input.
    userId: z.string().min(1).max(100),
  })
  .refine((m) => m.kind !== "received" || m.qty > 0, { message: "received stock must be a positive qty", path: ["qty"] })
  .refine((m) => m.kind !== "sold" || m.qty < 0, { message: "sold stock must be a negative qty", path: ["qty"] })
  .refine((m) => m.kind !== "adjusted" || m.reason !== undefined, { message: "an adjustment needs a reason", path: ["reason"] });
export type MovementInput = z.infer<typeof MovementInput>;

export interface MovementResult {
  // false: this source line was already recorded (a redelivered queue
  // message or a retried tool call), so nothing moved this time.
  recorded: boolean;
  onHand: number;
  countNeeded: boolean;
}

export async function recordMovement(tx: TenantTx, input: MovementInput): Promise<MovementResult> {
  const m = MovementInput.parse(input);
  // The company is tx.orgId (set by forTenant from the verified token); the
  // policy refuses any other org_id anyway. ON CONFLICT names the partial
  // unique index stock_movements_once.
  const inserted = await tx.query<{ movement_id: string }>(
    `INSERT INTO stock_movements (org_id, product_id, kind, qty, unit_cost, reason, source_type, source_ref, user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (org_id, source_type, source_ref, product_id) WHERE source_ref IS NOT NULL DO NOTHING
     RETURNING movement_id`,
    [tx.orgId, m.productId, m.kind, m.qty, m.unitCost ?? null, m.reason ?? null, m.sourceType, m.sourceRef ?? null, m.userId],
  );
  const level = await stockLevel(tx, m.productId);
  return { recorded: inserted.length === 1, ...level };
}

export const CountInput = z.object({
  productId: z.number().int().positive(),
  // What is physically on the shelf.
  counted: z.number().int().min(0).max(1_000_000),
  sourceType: z.enum(["count", "count_import"]),
  sourceRef: z.string().min(1).max(80).optional(),
  userId: z.string().min(1).max(100),
});
export type CountInput = z.infer<typeof CountInput>;

// A count becomes the movement that corrects the ledger: counted - on hand.
// The level row is locked first (FOR UPDATE), so a sale recorded at the same
// moment can't slip between reading on_hand and writing the correction.
// A count that matches the shelf moves nothing, but still clears the
// "count needed" flag: someone looked.
export async function recordCount(tx: TenantTx, input: CountInput): Promise<MovementResult & { difference: number }> {
  const c = CountInput.parse(input);
  const [row] = await tx.query<{ on_hand: number }>(
    "SELECT on_hand FROM stock_levels WHERE org_id = $1 AND product_id = $2 FOR UPDATE",
    [tx.orgId, c.productId],
  );
  const difference = c.counted - (row?.on_hand ?? 0);
  if (difference === 0) {
    await tx.query("UPDATE stock_levels SET count_needed = false WHERE org_id = $1 AND product_id = $2", [tx.orgId, c.productId]);
    return { recorded: false, difference, ...(await stockLevel(tx, c.productId)) };
  }
  const result = await recordMovement(tx, {
    productId: c.productId,
    kind: "counted",
    qty: difference,
    sourceType: c.sourceType,
    sourceRef: c.sourceRef,
    userId: c.userId,
  });
  return { ...result, difference };
}

async function stockLevel(tx: TenantTx, productId: number): Promise<{ onHand: number; countNeeded: boolean }> {
  const [row] = await tx.query<{ on_hand: number; count_needed: boolean }>(
    "SELECT on_hand, count_needed FROM stock_levels WHERE org_id = $1 AND product_id = $2",
    [tx.orgId, productId],
  );
  // No row: the product has never moved.
  return { onHand: row?.on_hand ?? 0, countNeeded: row?.count_needed ?? false };
}

// ------------------------------------------------------------ stock facts

// Everything the stock rules need about a set of products, in one query:
// on hand, on order (ordered - received on approved, sent and part-received
// POs), in draft (draft and submitted POs), the next expected date, the
// reorder settings, the preferred supplier's terms and cost, and units sold
// in the last 90 days (from the ledger).
export interface StockRow extends ReorderFacts {
  unit: string;
  bin: string | null;
  countNeeded: boolean;
  nextExpected: string | null;
}

export async function stockFacts(
  tx: TenantTx,
  filter: { productIds?: number[]; supplierId?: number; limit?: number } = {},
): Promise<StockRow[]> {
  const rows = await tx.query<{
    product_id: number;
    sku: string;
    name: string;
    unit: string;
    stocked: boolean;
    on_hand: number;
    count_needed: boolean;
    on_order: number;
    in_draft: number;
    next_expected: string | null;
    reorder_point: number;
    reorder_qty: number;
    bin: string | null;
    supplier_id: number | null;
    supplier_name: string | null;
    lead_time_days: number | null;
    min_order_value: number | null;
    free_freight_over: number | null;
    unit_cost: number | null;
    pack_size: number | null;
    sold90: number | null;
  }>(
    `WITH po AS (
       SELECT l.product_id,
              sum(CASE WHEN o.status IN ('approved', 'sent', 'partly_received') THEN greatest(l.qty_ordered - l.qty_received, 0) ELSE 0 END)::int AS on_order,
              sum(CASE WHEN o.status IN ('draft', 'submitted') THEN l.qty_ordered ELSE 0 END)::int AS in_draft,
              min(o.expected_on) FILTER (WHERE o.status IN ('sent', 'partly_received') AND l.qty_received < l.qty_ordered) AS next_expected
         FROM purchase_order_lines l
         JOIN purchase_orders o ON o.org_id = l.org_id AND o.po_id = l.po_id
        WHERE l.org_id = $1
        GROUP BY l.product_id
     ), sold AS (
       SELECT product_id, (-sum(qty))::int AS sold90
         FROM stock_movements
        WHERE org_id = $1 AND kind = 'sold' AND created_at >= now() - interval '90 days'
        GROUP BY product_id
     )
     SELECT p.product_id, p.sku, p.name, p.unit, p.stocked,
            coalesce(sl.on_hand, 0) AS on_hand, coalesce(sl.count_needed, false) AS count_needed,
            coalesce(po.on_order, 0) AS on_order, coalesce(po.in_draft, 0) AS in_draft,
            to_char(po.next_expected, 'YYYY-MM-DD') AS next_expected,
            coalesce(ss.reorder_point, 0) AS reorder_point, coalesce(ss.reorder_qty, 0) AS reorder_qty, ss.bin,
            s.supplier_id, s.name AS supplier_name, s.lead_time_days, s.min_order_value::float8 AS min_order_value,
            s.free_freight_over::float8 AS free_freight_over, si.unit_cost::float8 AS unit_cost, si.pack_size,
            sold.sold90
       FROM products p
       LEFT JOIN stock_levels sl ON sl.org_id = p.org_id AND sl.product_id = p.product_id
       LEFT JOIN stock_settings ss ON ss.org_id = p.org_id AND ss.product_id = p.product_id
       LEFT JOIN suppliers s ON s.org_id = ss.org_id AND s.supplier_id = ss.preferred_supplier_id
       LEFT JOIN supplier_items si ON si.org_id = ss.org_id AND si.supplier_id = ss.preferred_supplier_id AND si.product_id = p.product_id
       LEFT JOIN po ON po.product_id = p.product_id
       LEFT JOIN sold ON sold.product_id = p.product_id
      WHERE p.org_id = $1
        AND ($2::int[] IS NULL OR p.product_id = ANY($2::int[]))
        AND ($3::int IS NULL OR ss.preferred_supplier_id = $3)
      ORDER BY p.sku
      LIMIT $4`,
    [tx.orgId, filter.productIds ?? null, filter.supplierId ?? null, filter.limit ?? 10_000],
  );
  return rows.map((r) => ({
    productId: r.product_id,
    sku: r.sku,
    name: r.name,
    unit: r.unit,
    stocked: r.stocked,
    onHand: r.on_hand,
    countNeeded: r.count_needed,
    onOrder: r.on_order,
    inDraft: r.in_draft,
    nextExpected: r.next_expected,
    reorderPoint: r.reorder_point,
    reorderQty: r.reorder_qty,
    bin: r.bin,
    supplier:
      r.supplier_id === null
        ? null
        : { supplierId: r.supplier_id, name: r.supplier_name!, leadTimeDays: r.lead_time_days!, minOrderValue: r.min_order_value!, freeFreightOver: r.free_freight_over },
    packSize: r.pack_size ?? 1,
    unitCost: r.unit_cost,
    sold90: r.sold90,
  }));
}

// One person's own manual changes to one product in the last 24 hours (the
// staff limit counts them together, review round 3). Read in the caller's
// transaction; in the write it runs after the shelf row is locked.
export async function recentManualChanges(tx: TenantTx, productId: number, userId: string): Promise<{ units: number; net: number }> {
  const [row] = await tx.query<{ units: number; net: number }>(
    `SELECT coalesce(sum(abs(qty)), 0)::int AS units, coalesce(sum(qty), 0)::int AS net FROM stock_movements
      WHERE org_id = $1 AND product_id = $2 AND user_id = $3 AND source_type IN ('manual', 'count')
        AND created_at > now() - make_interval(hours => $4)`,
    [tx.orgId, productId, userId, ADJUST_WINDOW_HOURS],
  );
  return { units: row?.units ?? 0, net: row?.net ?? 0 };
}
