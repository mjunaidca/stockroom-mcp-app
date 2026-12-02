// Step 21: what Stockroom Inventory counts against a plan (SPEC.md 7.2).
// Always called inside the transaction that makes the change, AFTER
// lockPlan(tx) (src/platform/billing/limits.ts), so the count can't go stale
// between counting and writing.
import type { TenantTx } from "../platform/db";

export async function countStocked(tx: TenantTx): Promise<number> {
  const [row] = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM products WHERE org_id = $1 AND stocked", [tx.orgId]);
  return row!.n;
}

// The stopped_reason of an import whose batches never reached the queue.
export const QUEUE_FAILED = "The batches could not be queued; nothing was imported. Run the same file again.";

// Imports started this calendar month (UTC), whatever became of them: a
// refused or failed run still used a slot, or a bad file could be retried
// forever. The one exception: a run the queue never accepted (our outage,
// not the customer's file) gives its slot back.
export async function countImportsThisMonth(tx: TenantTx): Promise<number> {
  const [row] = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM imports WHERE org_id = $1 AND started_at >= date_trunc('month', now()) AND stopped_reason IS DISTINCT FROM $2", [tx.orgId, QUEUE_FAILED]);
  return row!.n;
}
