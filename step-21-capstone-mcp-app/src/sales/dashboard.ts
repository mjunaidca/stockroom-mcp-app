// Step 19: the data behind show_sales_dashboard (generative UI, approved parts).
//
// The model sends a spec: which PART (kpi, chart, table, report) shows which
// SOURCE (a name from the list below). This file turns each source into a
// filled-in panel with our own SQL. Three rules make that safe:
//
//  1. The model never sends a number. It names a source; the figures come
//     from the queries the other tools already use (src/sales/sales.ts), so a
//     dashboard can never disagree with get_sales_summary.
//  2. The model never names a company or a person. Every query runs inside
//     ONE forTenant transaction for the verified caller (pick C), with
//     row-level security on top. "my_draft" and "my_import" are the CALLER's.
//  3. Only listed parts fit a source. A source drawn as the wrong part is
//     refused with the allowed parts named, so the model can correct itself.
//
// One transaction for the whole screen (pick C) is also the step 18 speed
// fix where it matters most: a dashboard runs 3 to 15 queries, and each
// forTenant used to open its own Neon connection.
import { forTenant, type TenantTx } from "../platform/db";
import type { TenantContext } from "../platform/tenant";
import { questionRows, type Row } from "./sales";
import { importStatus } from "./imports";
import { findReport, reportView, runStatus, type ReportRow } from "./sales-report";
import { userState, type Draft } from "./user-state";
import type { Column, Dashboard, DashboardPart, Drill, Panel, ReportPanel } from "../../widgets/shared/dashboard-types";

export const MAX_PANELS = 6;

// The catalog of data the model may put on a screen, each with the parts
// that can draw it (the first is the default) and one line for the model.
export const SOURCES = {
  sales_totals: { parts: ["kpi"], about: "revenue, orders and average order for the period, each compared with the period before" },
  revenue_by_month: { parts: ["chart", "table"], about: "revenue per calendar month (chart bars open that month's orders)" },
  revenue_projection: {
    parts: ["chart"],
    about: "revenue per month with the next 1 to 3 months projected (average of the last three complete months, drawn hatched); for 'forecast' or 'where are we heading'",
  },
  top_products: { parts: ["chart", "table"], about: "best-selling products by revenue (bars open their orders)" },
  top_customers: { parts: ["chart", "table"], about: "biggest customers by revenue (bars open their orders)" },
  revenue_by_category: { parts: ["chart", "table"], about: "revenue per product category with its buyer and share" },
  revenue_by_city: { parts: ["chart", "table"], about: "revenue per customer city" },
  lapsed_customers: { parts: ["table", "kpi"], about: "customers with no order in the 60 days before the period's end" },
  unsold_products: { parts: ["table", "kpi"], about: "catalog products with no sales in the period" },
  recent_orders: { parts: ["table"], about: "the period's orders, newest first" },
  my_draft: { parts: ["table", "kpi"], about: "the signed-in user's own order draft, priced at today's list prices" },
  my_import: { parts: ["kpi"], about: "the signed-in user's latest bulk order import: imported, failed and still waiting" },
  latest_report: { parts: ["report"], about: "the latest year-end sales report the user may see, with its stage and, once drafted, its totals" },
} as const satisfies Record<string, { parts: readonly DashboardPart[]; about: string }>;

export type Source = keyof typeof SOURCES;
export const SOURCE_NAMES = Object.keys(SOURCES) as [Source, ...Source[]];

export interface PanelSpec {
  source: Source;
  part?: DashboardPart;
  title?: string;
  limit?: number;
  months_ahead?: number;
}

export interface DashboardSpec {
  title: string;
  from: string;
  to: string;
  compare: boolean;
  panels: PanelSpec[];
}

// The drill-down request (app-only tool): the orders behind one bar.
export interface OrdersFilter {
  from?: string;
  to?: string;
  month?: string;
  customer?: string; // exact email, from a top_customers bar
  product?: string; // exact SKU, from a top_products bar
}

// A spec the server refuses, with words the model can act on.
export class SpecError extends Error {
  override name = "SpecError";
}

// Checks what the schema cannot: that each part fits its source.
export function checkSpec(panels: PanelSpec[]): void {
  for (const p of panels) {
    const allowed: readonly DashboardPart[] = SOURCES[p.source].parts;
    if (p.part && !allowed.includes(p.part)) {
      throw new SpecError(`The source ${p.source} can't be drawn as a ${p.part}. Use one of: ${allowed.join(", ")} (or leave part out for ${allowed[0]}).`);
    }
  }
}

// ------------------------------------------------------------ periods --

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = (s: string) => new Date(`${s}T00:00:00Z`);

function monthEnd(year: number, month0: number): Date {
  return new Date(Date.UTC(year, month0 + 1, 0));
}

// Whole calendar months (1st to last day) compare with the same number of
// months before; any other range compares with the same number of days
// before. Q3 (Jul to Sep) compares with Q2 (Apr to Jun), not with 92 days.
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const f = day(from);
  const t = day(to);
  const wholeMonths = f.getUTCDate() === 1 && iso(monthEnd(t.getUTCFullYear(), t.getUTCMonth())) === to;
  if (wholeMonths) {
    const months = (t.getUTCFullYear() - f.getUTCFullYear()) * 12 + (t.getUTCMonth() - f.getUTCMonth()) + 1;
    const start = new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth() - months, 1));
    return { from: iso(start), to: iso(new Date(f.getTime() - DAY)) };
  }
  const days = Math.round((t.getTime() - f.getTime()) / DAY) + 1;
  return { from: iso(new Date(f.getTime() - days * DAY)), to: iso(new Date(f.getTime() - DAY)) };
}

// The first and last day of a "YYYY-MM" month.
export function monthRange(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return { from: `${month}-01`, to: iso(monthEnd(y, m - 1)) };
}

function nextMonth(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
}

// ---------------------------------------------------------- projection --

// The projection (pick D): the average of the last three COMPLETE months in
// the period, carried forward. Deliberately simple and labelled as such: it
// answers "where are we heading" honestly without pretending to be a model.
// A month is complete when its last day is on or before both the period's
// end and today, so a half-finished month never drags the average down.
export function project(
  months: { month: string; revenue: number }[],
  periodTo: string,
  today: string,
  ahead: number,
): { bars: { month: string; revenue: number; projected: boolean }[]; basis: string[] } | { error: string } {
  const complete = months.filter((m) => {
    const end = monthRange(m.month).to;
    return end <= periodTo && end <= today;
  });
  if (complete.length < 3) {
    return { error: "A projection needs at least three complete months of sales in the period. Widen the period (from) and try again." };
  }
  const basis = complete.slice(-3);
  const average = Math.round((basis.reduce((s, m) => s + m.revenue, 0) / 3) * 100) / 100;
  const bars = complete.map((m) => ({ ...m, projected: false }));
  let month = basis.at(-1)!.month;
  for (let i = 0; i < ahead; i++) {
    month = nextMonth(month);
    bars.push({ month, revenue: average, projected: true });
  }
  return { bars, basis: basis.map((m) => m.month) };
}

// -------------------------------------------------------------- panels --

const PKR = (n: unknown) => Number(n ?? 0);

const ORDER_COLUMNS: Column[] = [
  { key: "order_number", label: "Order", kind: "text" },
  { key: "order_date", label: "Date", kind: "date" },
  { key: "customer", label: "Customer", kind: "text" },
  { key: "city", label: "City", kind: "text" },
  { key: "units", label: "Units", kind: "count" },
  { key: "total", label: "Total (PKR)", kind: "pkr" },
];

// The orders behind a bar, or the period's recent orders. Same columns as
// list_orders; delivery notes are left out (people's free text has no place
// on a summary screen).
export async function ordersRows(db: TenantTx, filter: OrdersFilter, limit: number): Promise<{ rows: Row[]; total: number }> {
  const period = filter.month ? monthRange(filter.month) : { from: filter.from, to: filter.to };
  const params = [db.orgId, period.from ?? null, period.to ?? null, filter.customer ?? null, filter.product ?? null];
  const where = `o.org_id = $1
     AND ($2::date IS NULL OR o.order_date >= $2::date)
     AND ($3::date IS NULL OR o.order_date <= $3::date)
     AND ($4::text IS NULL OR cu.email = lower($4))
     AND ($5::text IS NULL OR EXISTS (SELECT 1 FROM order_items fi JOIN products p USING (org_id, product_id)
                                      WHERE fi.org_id = $1 AND fi.order_id = o.order_id AND p.sku = upper($5)))`;
  const rows = await db.query<Row>(
    `SELECT o.order_number, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, cu.name AS customer, cu.city,
            sum(i.quantity)::int AS units, round(sum(i.quantity * i.unit_price), 2)::float8 AS total
       FROM orders o JOIN customers cu USING (org_id, customer_id) JOIN order_items i USING (org_id, order_id)
      WHERE ${where}
      GROUP BY o.order_id, o.order_number, o.order_date, cu.name, cu.city
      ORDER BY o.order_date DESC, o.order_id DESC LIMIT $6`,
    [...params, limit],
  );
  const [count] = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM orders o JOIN customers cu USING (org_id, customer_id) WHERE ${where}`, params);
  return { rows, total: count?.n ?? 0 };
}

export function ordersTitle(filter: OrdersFilter, names: { customer?: string; product?: string }): string {
  if (filter.month) return `Orders in ${filter.month}`;
  if (filter.customer) return `Orders from ${names.customer ?? filter.customer}`;
  if (filter.product) return `Orders with ${names.product ?? filter.product}`;
  return "Recent orders";
}

type Ctx = {
  db: TenantTx;
  tenant: TenantContext;
  from: string;
  to: string;
  compare: { from: string; to: string } | null;
  today: string;
  // Filled in after the transaction: things that are not in Postgres.
  later: Array<() => Promise<void>>;
};

const rankedBars = (rows: Row[], key: (r: Row) => string, label: (r: Row) => string) =>
  rows.map((r) => ({ key: key(r), label: label(r), value: PKR(r.revenue) }));

const tableOf = (rows: Row[], columns: Column[]) => ({ columns, rows: rows.map((r) => Object.fromEntries(columns.map((c) => [c.key, r[c.key] ?? null]))) });

async function buildPanel(ctx: Ctx, spec: PanelSpec, id: string): Promise<Panel> {
  const { db, from, to } = ctx;
  const part = spec.part ?? SOURCES[spec.source].parts[0];
  const limit = spec.limit ?? 8;
  const base = { id, source: spec.source };
  const named = (fallback: string) => ({ ...base, title: spec.title ?? fallback });

  switch (spec.source) {
    case "sales_totals": {
      const now = (await questionRows(db, { question: "average_order_value", from, to, limit: 1 })).rows[0] ?? {};
      const before = ctx.compare ? ((await questionRows(db, { question: "average_order_value", ...ctx.compare, limit: 1 })).rows[0] ?? {}) : null;
      return {
        ...named("Headline"),
        part: "kpi",
        items: [
          { label: "Revenue (PKR)", value: PKR(now.revenue), kind: "pkr", previous: before ? PKR(before.revenue) : null },
          { label: "Orders", value: PKR(now.orders), kind: "count", previous: before ? PKR(before.orders) : null },
          { label: "Average order (PKR)", value: PKR(now.average_order_value), kind: "pkr", previous: before ? PKR(before.average_order_value) : null },
        ],
      };
    }
    case "revenue_by_month": {
      const { rows } = await questionRows(db, { question: "monthly_revenue", from, to, limit: 36 });
      if (part === "table") {
        return { ...named("Revenue by month"), part: "table", ...tableOf(rows, [
          { key: "month", label: "Month", kind: "text" },
          { key: "orders", label: "Orders", kind: "count" },
          { key: "units", label: "Units", kind: "count" },
          { key: "revenue", label: "Revenue (PKR)", kind: "pkr" },
        ]) };
      }
      const drill: Drill = { source: "orders", by: "month" };
      return { ...named("Revenue by month"), part: "chart", layout: "columns", bars: rows.map((r) => ({ key: String(r.month), label: String(r.month), value: PKR(r.revenue) })), drill };
    }
    case "revenue_projection": {
      const { rows } = await questionRows(db, { question: "monthly_revenue", from, to, limit: 36 });
      const ahead = spec.months_ahead ?? 3;
      const p = project(rows.map((r) => ({ month: String(r.month), revenue: PKR(r.revenue) })), to, ctx.today, ahead);
      if ("error" in p) return { ...named("Revenue projection"), part: "error", message: p.error };
      return {
        ...named("Revenue and projection"),
        part: "chart",
        layout: "columns",
        bars: p.bars.map((b) => ({ key: b.month, label: b.month, value: b.revenue, projected: b.projected })),
        drill: { source: "orders", by: "month" },
        note: `Hatched months are a projection: the average of ${p.basis.join(", ")}, carried forward. Not a forecast model.`,
      };
    }
    case "top_products": {
      const { rows } = await questionRows(db, { question: "top_products", from, to, limit });
      if (part === "table") {
        return { ...named("Top products"), part: "table", ...tableOf(rows, [
          { key: "name", label: "Product", kind: "text" },
          { key: "sku", label: "SKU", kind: "text" },
          { key: "category", label: "Category", kind: "text" },
          { key: "units", label: "Units", kind: "count" },
          { key: "revenue", label: "Revenue (PKR)", kind: "pkr" },
        ]) };
      }
      return { ...named("Top products"), part: "chart", layout: "ranked", bars: rankedBars(rows, (r) => String(r.sku), (r) => String(r.name)), drill: { source: "orders", by: "product" } };
    }
    case "top_customers": {
      const { rows } = await questionRows(db, { question: "best_customers", from, to, limit });
      if (part === "table") {
        return { ...named("Top customers"), part: "table", ...tableOf(rows, [
          { key: "customer", label: "Customer", kind: "text" },
          { key: "city", label: "City", kind: "text" },
          { key: "orders", label: "Orders", kind: "count" },
          { key: "last_order", label: "Last order", kind: "date" },
          { key: "revenue", label: "Revenue (PKR)", kind: "pkr" },
        ]) };
      }
      return {
        ...named("Top customers"),
        part: "chart",
        layout: "ranked",
        bars: rankedBars(rows, (r) => String(r.email), (r) => `${r.customer}${r.city ? `, ${r.city}` : ""}`),
        drill: { source: "orders", by: "customer" },
      };
    }
    case "revenue_by_category":
    case "revenue_by_city": {
      const byCity = spec.source === "revenue_by_city";
      const { rows } = await questionRows(db, { question: spec.source, from, to, limit });
      const title = byCity ? "Revenue by city" : "Revenue by category";
      if (part === "table") {
        return {
          ...named(title),
          part: "table",
          ...tableOf(
            rows,
            byCity
              ? [{ key: "city", label: "City", kind: "text" }, { key: "customers", label: "Customers", kind: "count" }, { key: "orders", label: "Orders", kind: "count" }, { key: "revenue", label: "Revenue (PKR)", kind: "pkr" }]
              : [{ key: "category", label: "Category", kind: "text" }, { key: "buyer", label: "Buyer", kind: "text" }, { key: "share_percent", label: "Share %", kind: "text" }, { key: "revenue", label: "Revenue (PKR)", kind: "pkr" }],
          ),
        };
      }
      const label = (r: Row) => String(byCity ? r.city : r.category);
      return { ...named(title), part: "chart", layout: "ranked", bars: rankedBars(rows, label, label) };
    }
    case "lapsed_customers": {
      const { rows, truncated } = await questionRows(db, { question: "lapsed_customers", to, limit: part === "kpi" ? 500 : limit });
      if (part === "kpi") {
        return { ...named("Lapsed customers"), part: "kpi", items: [{ label: "Lapsed customers", value: rows.length, kind: "count", hint: truncated ? "500 or more" : "no order in 60 days" }] };
      }
      return { ...named("Lapsed customers"), part: "table", ...tableOf(rows, [
        { key: "customer", label: "Customer", kind: "text" },
        { key: "city", label: "City", kind: "text" },
        { key: "last_order", label: "Last order", kind: "date" },
        { key: "days_since_last_order", label: "Days since", kind: "count" },
      ]), note: `No order in the 60 days before ${to}.` };
    }
    case "unsold_products": {
      const { rows, truncated } = await questionRows(db, { question: "unsold_products", from, to, limit: part === "kpi" ? 500 : limit });
      if (part === "kpi") {
        return { ...named("Unsold products"), part: "kpi", items: [{ label: "Products not sold", value: rows.length, kind: "count", hint: truncated ? "500 or more" : `${from} to ${to}` }] };
      }
      return { ...named("Products that did not sell"), part: "table", ...tableOf(rows, [
        { key: "name", label: "Product", kind: "text" },
        { key: "sku", label: "SKU", kind: "text" },
        { key: "category", label: "Category", kind: "text" },
        { key: "list_price", label: "List price (PKR)", kind: "pkr" },
      ]) };
    }
    case "recent_orders": {
      const { rows, total } = await ordersRows(db, { from, to }, limit);
      return { ...named("Recent orders"), part: "table", columns: ORDER_COLUMNS, rows, total };
    }
    case "my_draft": {
      // The draft lives in the caller's own Durable Object (step 11), named
      // from the verified company and user, never from input. Prices come
      // from this transaction, so the total uses today's list prices.
      const draft: Draft | null = await userState(ctx.tenant).getDraft();
      const skus = draft?.lines.map((l) => l.sku) ?? [];
      const prices = skus.length
        ? await db.query<{ sku: string; list_price: number }>("SELECT sku, list_price::float8 AS list_price FROM products WHERE org_id = $1 AND sku = ANY($2::text[])", [db.orgId, skus])
        : [];
      const price = new Map(prices.map((p) => [p.sku, p.list_price]));
      const lines = (draft?.lines ?? []).map((l) => {
        const unit = price.get(l.sku) ?? null;
        return { name: l.name, sku: l.sku, quantity: l.quantity, unit_price: unit, line_total: unit === null ? null : Math.round(unit * l.quantity * 100) / 100 };
      });
      const total = Math.round(lines.reduce((s, l) => s + (l.line_total ?? 0), 0) * 100) / 100;
      const who = draft?.customer ? `for ${draft.customer.name}` : "no customer yet";
      if (part === "kpi") {
        return { ...named("My order draft"), part: "kpi", items: [{ label: "Draft total (PKR)", value: total, kind: "pkr", hint: `${lines.length} line(s), ${who}` }] };
      }
      return {
        ...named("My order draft"),
        part: "table",
        columns: [
          { key: "name", label: "Product", kind: "text" },
          { key: "sku", label: "SKU", kind: "text" },
          { key: "quantity", label: "Qty", kind: "count" },
          { key: "unit_price", label: "Price (PKR)", kind: "pkr" },
          { key: "line_total", label: "Line total (PKR)", kind: "pkr" },
        ],
        rows: lines,
        note: draft ? `Draft ${who}, total ${total.toLocaleString("en-PK")} PKR at today's prices. Submitting stays with submit_order_draft.` : "Your draft is empty.",
      };
    }
    case "my_import": {
      const status = await importStatus(db, ctx.tenant.userId);
      if (!status) return { ...named("My order import"), part: "error", message: "You have not started an order import yet." };
      return {
        ...named("My order import"),
        part: "kpi",
        items: [
          { label: "Orders imported", value: status.imported, kind: "count", hint: `of ${status.orders} in the file` },
          { label: "Failed", value: status.failed + status.refused, kind: "count", hint: status.failure_kinds.map((k) => `${k.orders} ${k.kind}`).join(", ") || undefined },
          { label: "Still waiting", value: status.waiting, kind: "count", hint: status.state.replace("_", " ") },
        ],
        note: `Import started ${status.started_at}.${status.stopped_reason ? ` Stopped: ${status.stopped_reason}` : ""}`,
      };
    }
    case "latest_report": {
      const row: ReportRow | null = await findReport(db, ctx.tenant);
      const panel: Panel = { ...named("Year-end sales report"), part: "report", report: null };
      // The Workflow's own status is not in Postgres: read it after the
      // transaction commits, so the connection is not held while we wait.
      if (row) {
        ctx.later.push(async () => {
          panel.report = reportView(row, await runStatus(row), false, ctx.tenant.userId) as ReportPanel;
        });
      }
      return panel;
    }
  }
}

// One screen, one transaction (pick C). Panels are built in order, so the
// screen reads top to bottom as the model laid it out.
export async function buildDashboard(tenant: TenantContext, spec: DashboardSpec, today: string): Promise<Dashboard> {
  checkSpec(spec.panels);
  const compare = spec.compare ? previousPeriod(spec.from, spec.to) : null;
  const later: Ctx["later"] = [];
  const { panels, currency } = await forTenant(tenant, "read", async (db) => {
    const ctx: Ctx = { db, tenant, from: spec.from, to: spec.to, compare, today, later };
    const out: Panel[] = [];
    for (const [i, p] of spec.panels.entries()) out.push(await buildPanel(ctx, p, `p${i + 1}`));
    // Review fix (step 20, since step 19): the labels name the company's own
    // currency (company_settings, step 07), read in the same transaction.
    const [row] = await db.query<{ currency: string }>("SELECT currency FROM company_settings WHERE org_id = $1", [db.orgId]);
    return { panels: out, currency: row?.currency ?? "PKR" };
  });
  for (const fill of later) await fill();
  return { title: spec.title, period: { from: spec.from, to: spec.to }, compare, panels: currency === "PKR" ? panels : panels.map((p) => inCurrency(p, currency)) };
}

// The drill-down (pick B2): the orders behind one bar, for the app-only tool.
export async function drillPanel(tenant: TenantContext, filter: OrdersFilter): Promise<Panel> {
  return forTenant(tenant, "read", async (db) => {
    const { rows, total } = await ordersRows(db, filter, 25);
    // Name the customer or product by the caller's own catalog, so the title
    // reads "Orders from Lahore Fresh", not an email or SKU.
    const names: { customer?: string; product?: string } = {};
    if (filter.customer) {
      const [c] = await db.query<{ name: string }>("SELECT name FROM customers WHERE org_id = $1 AND email = lower($2)", [db.orgId, filter.customer]);
      names.customer = c?.name;
    }
    if (filter.product) {
      const [p] = await db.query<{ name: string }>("SELECT name FROM products WHERE org_id = $1 AND sku = upper($2)", [db.orgId, filter.product]);
      names.product = p?.name;
    }
    return { id: "drill", source: "orders", part: "table", title: ordersTitle(filter, names), columns: ORDER_COLUMNS, rows, total };
  });
}

// What the model reads: every panel's figures in a few lines, so it can talk
// about the screen without a second call. Free text from the data (names) is
// quoted as data by the caller's fence when needed; here only figures and
// the server's own words appear, plus names in table previews.
export function dashboardText(d: Dashboard): string {
  const lines = [`Dashboard "${d.title}", ${d.period?.from} to ${d.period?.to}${d.compare ? `, compared with ${d.compare.from} to ${d.compare.to}` : ""}:`];
  for (const p of d.panels) {
    if (p.part === "kpi") lines.push(`- ${p.title}: ` + p.items.map((i) => `${i.label} ${i.value}${i.previous != null ? ` (before: ${i.previous})` : ""}`).join("; "));
    else if (p.part === "chart") lines.push(`- ${p.title}: ` + p.bars.map((b) => `${b.label} ${b.value}${b.projected ? " (projection)" : ""}`).join("; ") + (p.note ? ` ${p.note}` : ""));
    else if (p.part === "table") lines.push(`- ${p.title}: ${p.rows.length} row(s)` + (p.rows.length ? `, first: ${p.rows.slice(0, 5).map((r) => String(r[p.columns[0]!.key])).join("; ")}` : "") + (p.note ? `. ${p.note}` : ""));
    else if (p.part === "report") lines.push(`- ${p.title}: ${p.report ? `${p.report.stage}, ${p.report.period.from} to ${p.report.period.to}` : "none started yet"}`);
    else lines.push(`- ${p.title}: ${p.message}`);
  }
  lines.push("The dashboard is on screen where the chat can draw one: give the headline and what stands out, not every number.");
  return lines.join("\n");
}

// The panels are built with "(PKR)" in their money labels and notes; a
// company that set another currency sees its own code there instead. Only
// label and note texts change; the numbers are the same (stored as charged).
function inCurrency(panel: Panel, currency: string): Panel {
  const swap = (text: string) => text.replace(/\(PKR\)/g, `(${currency})`).replace(/ PKR\b/g, ` ${currency}`);
  return JSON.parse(JSON.stringify(panel), (key, value) => ((key === "label" || key === "note" || key === "title") && typeof value === "string" ? swap(value) : value)) as Panel;
}
