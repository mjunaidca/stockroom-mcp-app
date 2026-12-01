// What each plan is called and costs. Code, not database rows: a plan's
// terms change with a deploy (reviewed in a diff), and Stripe only tells us
// WHICH plan a company pays for.
//
// Step 21 (Prompt E): the sales assistant's unit meter is gone (units per
// tool, a monthly allowance, the CompanyUsage Durable Object). Prompt H
// replaces these four plans with the spec's (SPEC.md 7.2: Free, Inventory at
// $79 a month, Enterprise by hand) and their limits on users, stocked
// products and imports, counted by query in the same transaction as the
// change. Until then a plan is a name and a price, and nothing is limited.

export type Plan = "free" | "pro" | "team" | "enterprise";
export type PaidPlan = "pro" | "team";

export interface PlanTerms {
  name: string;
  // What Stripe charges, shown to people (the real price lives in Stripe).
  price: string;
}

export const PLANS: Record<Plan, PlanTerms> = {
  free: { name: "Free", price: "$0" },
  pro: { name: "Pro", price: "$29 a month" },
  team: { name: "Team", price: "$99 a month" },
  // Set by hand for a company on a contract.
  enterprise: { name: "Enterprise", price: "by contract" },
};

export const PAID_PLANS = ["pro", "team"] as const satisfies readonly PaidPlan[];

export function isPlan(value: unknown): value is Plan {
  return typeof value === "string" && value in PLANS;
}
