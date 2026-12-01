// What each plan includes (SPEC.md 7.2). Code, not database rows: a plan's
// terms change with a deploy (reviewed in a diff), and Stripe only tells us
// WHICH plan a company pays for.
//
// Step 21: Stockroom Inventory has one plan Stripe sells (Inventory, $79 a
// month), Free, and Enterprise set by hand. Each plan limits three things a
// customer understands, not "units": the people in the company, the products
// it stocks and the CSV imports it runs a month. They are counted by query,
// in the same transaction as the change, with the company's billing row
// locked (src/platform/billing/limits.ts), so two changes at once can't both
// slip past the last free slot. No meter, no Durable Object.

export type Plan = "free" | "inventory" | "enterprise";
export type PaidPlan = "inventory";
export type Limited = "users" | "stocked_products" | "imports_per_month";

export interface PlanTerms {
  name: string;
  // What Stripe charges, shown to people (the real price lives in Stripe).
  price: string;
  limits: Record<Limited, number>;
}

export const PLANS: Record<Plan, PlanTerms> = {
  free: { name: "Free", price: "$0", limits: { users: 2, stocked_products: 100, imports_per_month: 2 } },
  inventory: { name: "Inventory", price: "$79 a month", limits: { users: 10, stocked_products: 10_000, imports_per_month: 60 } },
  // Set by hand for a company on a contract. Generous, not unlimited: a
  // runaway script still stops somewhere.
  enterprise: { name: "Enterprise", price: "by contract", limits: { users: 500, stocked_products: 200_000, imports_per_month: 2_000 } },
};

export const PAID_PLANS = ["inventory"] as const satisfies readonly PaidPlan[];

export function isPlan(value: unknown): value is Plan {
  return typeof value === "string" && value in PLANS;
}

export const LIMIT_WORDS: Record<Limited, string> = {
  users: "people (members and open invitations)",
  stocked_products: "stocked products",
  imports_per_month: "imports this month",
};
