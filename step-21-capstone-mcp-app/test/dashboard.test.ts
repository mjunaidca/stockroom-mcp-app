// Step 19: show_sales_dashboard (approved parts) and its drill-down.
// The rules under test: every number comes from our SQL and agrees with the
// other tools; a part that doesn't fit its source is refused; the drill-down
// is app-only; and nothing on a dashboard crosses companies, on either tier.
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, refillWrites, rpc, type ToolResult } from "./helpers";
import { seedCompany, setTier } from "./sales-db";
import { newUser, type TestUser } from "./users";
import { ORDER, ORDER_TOTAL } from "./event-helpers";
import { checkSpec, previousPeriod, project, SpecError } from "../src/sales/dashboard";
import { defaultPeriod } from "../src/sales/tools/dashboard";
import type { Dashboard, Panel } from "../widgets/shared/dashboard-types";

type Kpi = Extract<Panel, { part: "kpi" }>;
type Chart = Extract<Panel, { part: "chart" }>;
type Table = Extract<Panel, { part: "table" }>;

let alpha: TestUser; // shared tier, demo data
let indus: TestUser; // dedicated tier (its own database), demo data + one extra order

// The whole demo year, so every month has sales.
const YEAR = { from: "2025-12-01", to: "2026-11-30" };

const dashboard = async (as: TestUser, args: Record<string, unknown>) => {
  const result = (await callTool("show_sales_dashboard", { title: "Test", ...YEAR, ...args }, as)).result as ToolResult;
  return { result, d: result.structuredContent as unknown as Dashboard };
};
const totals = (d: Dashboard) => (d.panels[0] as Kpi).items;

beforeAll(async () => {
  alpha = await newUser("dash-alpha");
  indus = await newUser("dash-indus");
  await setTier(indus.orgId, "dedicated");
  await seedCompany(alpha.orgId);
  await seedCompany(indus.orgId, "indus");
  await refillWrites(indus);
  await callTool("create_order", ORDER, indus);
});

describe("periods and the projection (no database)", () => {
  it("compares whole months with the same months before, other ranges with the same days", () => {
    expect(previousPeriod("2026-07-01", "2026-09-30")).toEqual({ from: "2026-04-01", to: "2026-06-30" });
    expect(previousPeriod("2026-02-01", "2026-02-28")).toEqual({ from: "2026-01-01", to: "2026-01-31" });
    expect(previousPeriod("2026-03-10", "2026-03-19")).toEqual({ from: "2026-02-28", to: "2026-03-09" });
  });

  it("defaults to the last three complete months", () => {
    expect(defaultPeriod("2026-12-01")).toEqual({ from: "2026-09-01", to: "2026-11-30" });
    expect(defaultPeriod("2026-01-15")).toEqual({ from: "2025-10-01", to: "2025-12-31" });
  });

  it("projects the average of the last three COMPLETE months, and refuses with fewer", () => {
    const months = ["2026-07", "2026-08", "2026-09", "2026-10"].map((month, i) => ({ month, revenue: [100, 200, 300, 999][i]! }));
    // October is not over on 2026-10-20, so it is left out of the basis and the bars.
    const p = project(months, "2026-10-31", "2026-10-20", 2);
    expect("bars" in p && p.basis).toEqual(["2026-07", "2026-08", "2026-09"]);
    expect("bars" in p && p.bars.filter((b) => b.projected)).toEqual([
      { month: "2026-10", revenue: 200, projected: true },
      { month: "2026-11", revenue: 200, projected: true },
    ]);
    expect(project(months.slice(0, 2), "2026-10-31", "2026-12-01", 1)).toHaveProperty("error");
  });

  it("refuses a part that doesn't fit its source, naming the ones that do", () => {
    expect(() => checkSpec([{ source: "sales_totals", part: "chart" }])).toThrow(SpecError);
    expect(() => checkSpec([{ source: "sales_totals", part: "chart" }])).toThrow(/kpi/);
    expect(() => checkSpec([{ source: "revenue_by_month", part: "table" }])).not.toThrow();
  });
});

describe("show_sales_dashboard", () => {
  it("fills the panels in the order asked, from the same queries as get_sales_summary", async () => {
    const { result, d } = await dashboard(alpha, { panels: [{ source: "sales_totals" }, { source: "revenue_by_month" }, { source: "top_customers", limit: 3 }] });
    expect(result.isError).toBeFalsy();
    expect(d.panels.map((p) => `${p.part}:${p.source}`)).toEqual(["kpi:sales_totals", "chart:revenue_by_month", "chart:top_customers"]);

    const summary = (await callTool("get_sales_summary", { ...YEAR, group_by: "month" }, alpha)).result!.structuredContent as {
      totals: { orders: number; revenue: number };
      groups: { month: string; revenue: number }[];
    };
    expect(totals(d).find((i) => i.label === "Revenue (PKR)")?.value).toBe(summary.totals.revenue);
    expect(totals(d).find((i) => i.label === "Orders")?.value).toBe(summary.totals.orders);
    expect((d.panels[1] as Chart).bars.map((b) => b.value)).toEqual(summary.groups.map((g) => g.revenue));
    expect((d.panels[2] as Chart).bars).toHaveLength(3);
    // The model reads the figures too, so it can talk about the screen.
    expect(result.content[0]?.text).toContain(String(summary.totals.revenue));
  });

  it("compares with the period before, or not", async () => {
    const { d } = await dashboard(alpha, { from: "2026-07-01", to: "2026-09-30", panels: [{ source: "sales_totals" }] });
    expect(d.compare).toEqual({ from: "2026-04-01", to: "2026-06-30" });
    expect(totals(d)[0]?.previous).toEqual(expect.any(Number));
    const off = await dashboard(alpha, { from: "2026-07-01", to: "2026-09-30", compare: false, panels: [{ source: "sales_totals" }] });
    expect(off.d.compare).toBeNull();
    expect(totals(off.d)[0]?.previous).toBeNull();
  });

  it("draws the projection hatched, with its basis said in words", async () => {
    const { d } = await dashboard(alpha, { panels: [{ source: "revenue_projection", months_ahead: 2 }] });
    const chart = d.panels[0] as Chart;
    expect(chart.part).toBe("chart");
    expect(chart.bars.filter((b) => b.projected)).toHaveLength(2);
    expect(chart.note).toMatch(/projection.*Not a forecast model/);
  });

  it("refuses a part that doesn't fit, as a tool error the model can fix", async () => {
    const { result } = await dashboard(alpha, { panels: [{ source: "latest_report", part: "table" }] });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("Use one of: report");
  });

  it("takes no company or user from input, and at most six panels", async () => {
    const extra = await rpc("tools/call", { name: "show_sales_dashboard", arguments: { title: "X", panels: Array(7).fill({ source: "sales_totals" }) } }, alpha);
    expect(JSON.stringify(extra)).toMatch(/6|too_big|isError/);
    const list = await rpc<{ tools: { name: string; inputSchema: { properties: Record<string, unknown> } }[] }>("tools/list", {}, alpha);
    const props = Object.keys(list.result!.tools.find((t) => t.name === "show_sales_dashboard")!.inputSchema.properties);
    expect(props).toEqual(["title", "from", "to", "compare", "panels"]);
  });

  it("shows the caller's own draft and import, never someone else's", async () => {
    await refillWrites(indus);
    await callTool("add_to_order_draft", { customer: "orders@alnoor-mart.pk", items: [{ sku: "OIL-CAN-5", quantity: 2 }] }, indus);
    const mine = await dashboard(indus, { panels: [{ source: "my_draft" }, { source: "my_import" }] });
    expect((mine.d.panels[0] as Table).rows).toHaveLength(1);
    expect(mine.d.panels[1]).toMatchObject({ part: "error", message: expect.stringContaining("not started an order import") });
    const theirs = await dashboard(alpha, { panels: [{ source: "my_draft" }] });
    expect((theirs.d.panels[0] as Table).rows).toHaveLength(0);
    await callTool("clear_order_draft", {}, indus);
  });

  it("has a report panel even before any report exists", async () => {
    const { d } = await dashboard(alpha, { panels: [{ source: "latest_report" }] });
    expect(d.panels[0]).toMatchObject({ part: "report", report: null });
  });
});

describe("tenant isolation (Step 19 checklist)", () => {
  it("each company sees only its own figures, on the shared and the dedicated tier", async () => {
    const a = totals((await dashboard(alpha, { panels: [{ source: "sales_totals" }] })).d);
    const b = totals((await dashboard(indus, { panels: [{ source: "sales_totals" }] })).d);
    const rev = (items: typeof a) => items.find((i) => i.label === "Revenue (PKR)")!.value;
    // Same demo data, plus Indus's one extra order dated 2026-11-20.
    expect(rev(b) - rev(a)).toBeCloseTo(ORDER_TOTAL, 2);
  });

  it("a drill-down can't open another company's customer", async () => {
    const top = (await dashboard(alpha, { panels: [{ source: "top_customers", limit: 1 }] })).d.panels[0] as Chart;
    const email = top.bars[0]!.key;
    expect(email).toContain("@");
    const own = (await callTool("get_dashboard_panel", { ...YEAR, panel: { part: "table", source: "orders", customer: email } }, alpha)).result!;
    expect(((own.structuredContent as { panel: Table }).panel.rows.length)).toBeGreaterThan(0);
    // A stranger company with no data asks for the same email: nothing.
    const stranger = await newUser("dash-stranger");
    const other = (await callTool("get_dashboard_panel", { ...YEAR, panel: { part: "table", source: "orders", customer: email } }, stranger)).result!;
    expect((other.structuredContent as { panel: Table }).panel).toMatchObject({ rows: [], total: 0 });
    const empty = await dashboard(stranger, { panels: [{ source: "sales_totals" }, { source: "top_customers" }] });
    expect(totals(empty.d).every((i) => i.value === 0)).toBe(true);
    expect((empty.d.panels[1] as Chart).bars).toEqual([]);
  });
});

describe("get_dashboard_panel (the drill-down)", () => {
  it("is offered to the screen only, not the model", async () => {
    const list = await rpc<{ tools: { name: string; _meta?: { ui?: { visibility?: string[] } } }[] }>("tools/list", {}, alpha);
    expect(list.result!.tools.find((t) => t.name === "get_dashboard_panel")?._meta?.ui?.visibility).toEqual(["app"]);
    expect(list.result!.tools.find((t) => t.name === "show_sales_dashboard")?._meta?.ui?.visibility).toBeUndefined();
  });

  it("opens one month's orders, and wants exactly one filter", async () => {
    const month = (await callTool("get_dashboard_panel", { panel: { part: "table", source: "orders", month: "2026-07" } }, alpha)).result!;
    const panel = (month.structuredContent as { panel: Table }).panel;
    expect(panel.title).toBe("Orders in 2026-07");
    expect(panel.rows.every((r) => String(r.order_date).startsWith("2026-07"))).toBe(true);
    const two = await rpc("tools/call", { name: "get_dashboard_panel", arguments: { panel: { part: "table", source: "orders", month: "2026-07", product: "OIL-CAN-5" } } }, alpha);
    expect(JSON.stringify(two)).toContain("exactly one");
  });
});
