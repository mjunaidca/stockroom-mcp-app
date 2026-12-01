// Step 21: what Stockroom Inventory counts against a plan (SPEC.md 7.2).
// Always called inside the transaction that makes the change, AFTER
// lockPlan(tx) (src/platform/billing/limits.ts), so the count can't go stale
// between counting and writing.
import type { TenantTx } from "../platform/db";

export async function countStocked(tx: TenantTx): Promise<number> {
  const [row] = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM products WHERE org_id = $1 AND stocked", [tx.orgId]);
  return row!.n;
}

// Imports started this calendar month (UTC), whatever became of them: a
// refused or failed run still used a slot, or a bad file could be retried forever.
export async function countImportsThisMonth(tx: TenantTx): Promise<number> {
  const [row] = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM imports WHERE org_id = $1 AND started_at >= date_trunc('month', now())", [tx.orgId]);
  return row!.n;
}
