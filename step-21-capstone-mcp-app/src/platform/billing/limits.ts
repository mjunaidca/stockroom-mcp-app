// Plan limits, checked where a change happens (SPEC.md 7.2). The product
// counts what it has (people, stocked products, imports); this file holds the
// plan, the lock and the words.
//
// Why a lock: "count, then add" is two steps. Two clerks adding the 100th and
// 101st product at the same moment would both count 99 and both be allowed.
// So every limit check first locks the company's billing row (SELECT ... FOR
// UPDATE, in the same transaction as the change): the second change waits
// until the first commits, then counts 100 and is refused. A company with no
// billing row (Free, never paid) gets one first, so there is always a row to lock.
import type { TenantTx } from "../db";
import { billingPageUrl, upsellOn } from "./links";
import { isPlan, LIMIT_WORDS, PLANS, type Limited, type Plan } from "../plans";

export async function lockPlan(tx: Pick<TenantTx, "query" | "orgId">): Promise<Plan> {
  await tx.query("INSERT INTO billing_accounts (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING", [tx.orgId]);
  const [row] = await tx.query<{ plan: string }>("SELECT plan FROM billing_accounts WHERE org_id = $1 FOR UPDATE", [tx.orgId]);
  return isPlan(row?.plan) ? row!.plan : "free";
}

export type LimitCheck = { ok: true } | { ok: false; reason: string };

// May `adding` more of `what` be added, with `current` already counted?
export function withinLimit(plan: Plan, what: Limited, current: number, adding: number, orgId: string): LimitCheck {
  const limit = PLANS[plan].limits[what];
  if (current + adding <= limit) return { ok: true };
  const upgrade =
    plan === "free" && upsellOn()
      ? ` The Inventory plan (${PLANS.inventory.price}) allows ${PLANS.inventory.limits[what].toLocaleString("en-US")}; the company's owner can upgrade at ${billingPageUrl(orgId, "inventory")} (payment happens on Stripe's page).`
      : plan === "free"
        ? " The company's owner can change the plan in Stockroom's account settings."
        : " Contact Stockroom to raise it.";
  return {
    ok: false,
    reason: `Plan limit reached: the ${PLANS[plan].name} plan allows ${limit.toLocaleString("en-US")} ${LIMIT_WORDS[what]}, and this company has ${current.toLocaleString("en-US")}. Nothing was changed.${upgrade}`,
  };
}
