// Step 20: what each plan includes, and what each tool costs. Code, not
// database rows: a plan's limits change with a deploy (reviewed in a diff),
// and Stripe only tells us WHICH plan a company pays for.
//
// Units, not calls (DISCUSSION.md, prompt 2): a year-end report costs us a
// Workflow with many steps, a search costs a bge-m3 embedding, a list costs
// one small query. So each tool has a price in units, and each plan a monthly
// allowance. The month is the calendar month in UTC.

export type Plan = "free" | "pro" | "team" | "enterprise";
export type PaidPlan = "pro" | "team";

export interface PlanLimits {
  name: string;
  // What Stripe charges, shown to people (the real price lives in Stripe).
  price: string;
  unitsPerMonth: number;
  reportsPerMonth: number;
}

export const PLANS: Record<Plan, PlanLimits> = {
  free: { name: "Free", price: "$0", unitsPerMonth: 200, reportsPerMonth: 1 },
  pro: { name: "Pro", price: "$29 a month", unitsPerMonth: 3_000, reportsPerMonth: 10 },
  team: { name: "Team", price: "$99 a month", unitsPerMonth: 15_000, reportsPerMonth: 50 },
  // Set by hand for a company on a contract (Indus Retail, dedicated tier).
  // Generous, not unlimited: a runaway script still stops somewhere.
  enterprise: { name: "Enterprise", price: "by contract", unitsPerMonth: 100_000, reportsPerMonth: 500 },
};

export const PAID_PLANS = ["pro", "team"] as const satisfies readonly PaidPlan[];

export function isPlan(value: unknown): value is Plan {
  return typeof value === "string" && value in PLANS;
}

// Tools that cost nothing: reading your own plan, the upgrade link, status checks (the task
// widget polls get_report_status every 5 seconds; charging for that would
// eat a plan while someone just watches a report), and the dashboard's
// app-only drill-down (a click inside a screen already paid for).
export const FREE_TOOLS = new Set(["get_my_plan", "upgrade_plan", "get_report_status", "get_import_status", "get_dashboard_panel", "list_my_companies"]);

// Tools that cost more than one unit. Everything else costs 1, including
// show_sales_dashboard: one question, one unit, however many queries the
// server runs to answer it.
export const TOOL_UNITS: Record<string, number> = {
  start_sales_report: 20,
  search_sales_policy: 2,
  find_products: 2,
  add_policy_document: 5,
};

// bulk_import_orders is priced by size: 1 unit per 50 CSV rows, at least 1.
export const IMPORT_ROWS_PER_UNIT = 50;

// The calendar month a usage count belongs to, in UTC: "2026-12".
export function periodOf(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

// When the current period ends (the first instant of next month, UTC).
export function periodEnd(period: string): Date {
  const [y, m] = period.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 1));
}

// Step 20, prompt 4: one call that takes at least this share of the month's
// units asks the user first, saying how much it uses (a year-end report on
// Free: 20 of 200 units, 10%).
export const CONFIRM_SHARE = 0.1;
