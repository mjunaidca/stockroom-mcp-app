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
