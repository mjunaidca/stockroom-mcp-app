// Step 19: generative UI. show_sales_dashboard (first named show_dashboard:
// renamed after the live test, because claude.ai SEARCHES a connector's tools
// and loads only the matches, so the name and first words are search keys;
// "how did we do last quarter" found get_sales_summary, not show_dashboard) lets the MODEL design the screen
// from approved parts (book lesson 20.10): it picks parts and data sources by
// name, the server fills them with the caller's company's data in one
// transaction, and the dashboard widget draws only catalog parts.
//
// get_dashboard_panel is the drill-down behind a chart bar (pick B2). It is
// app-only (_meta.ui.visibility ["app"]): the widget may call it, through the
// host and as the signed-in person; the model is not offered it, so its tool
// list grows by one tool, not two.
//
// Registered for ONE caller: `tenant` comes from the verified token.
import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type { TenantContext } from "../../platform/tenant";
import { widget } from "../widgets";
import { buildDashboard, dashboardText, drillPanel, MAX_PANELS, SOURCE_NAMES, SOURCES, SpecError } from "../dashboard";
import { DASHBOARD_PARTS } from "../../../widgets/shared/dashboard-types";
import { databaseUnavailable, isoDate, readOnly } from "../../platform/server";

// "Last quarter" when the model gives no period: the last three complete
// calendar months before today.
// Review fix (step 20): the longest period a dashboard shows, in months.
export const MAX_PERIOD_MONTHS = 36;

export function defaultPeriod(today: string): { from: string; to: string } {
  const t = new Date(`${today}T00:00:00Z`);
  const start = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 3, 1));
  const end = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), 0));
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

const sourceList = SOURCE_NAMES.map((s) => `${s} (${SOURCES[s].parts.join(" or ")}): ${SOURCES[s].about}`).join("; ");

const panelSpec = z.object({
  source: z.enum(SOURCE_NAMES).describe("Which data to show. See the list in the tool description."),
  part: z.enum(DASHBOARD_PARTS).optional().describe("How to draw it: kpi, chart, table or report. Leave out for the source's default (the first one listed)."),
  title: z.string().trim().min(2).max(60).optional().describe("A short heading for this panel. Leave out for the standard one."),
  limit: z.number().int().min(1).max(20).optional().describe("Rows or bars for rankings and tables, 1 to 20. Default 8."),
  months_ahead: z.number().int().min(1).max(3).optional().describe("revenue_projection only: how many months to project, 1 to 3. Default 3."),
});

const loosePanel = z.looseObject({ id: z.string(), part: z.string(), title: z.string(), source: z.string() });

export function registerDashboardTools(server: McpServer, tenant: TenantContext): void {
  registerAppTool(
    server,
    "show_sales_dashboard",
    {
      title: "Show a sales dashboard",
      description:
        "Sales dashboard and overview: how did we do last month, last quarter or this year, how sales are going, where they are heading (forecast, projection), and several sales views on one screen. " +
        "Builds the screen for the user's company from approved parts: you choose up to 6 panels, each a data source drawn as a kpi (headline figures), chart, table or report, and the server fills every number from the company's own data. " +
        "Use it when the user wants an overview, a dashboard or 'how did we do' over a period, a forecast or projection, or several views at once (for example totals with a chart and the top customers), " +
        "and to show their own order draft, latest import or year-end report alongside or instead of sales. For one breakdown on its own ('top products in March') get_sales_summary is enough; to see specific orders by customer or product use list_orders. " +
        `Sources (allowed parts, default first): ${sourceList}. ` +
        "Good layouts: 'how did we do last quarter' = sales_totals, revenue_by_month, top_customers. 'forecast' = sales_totals, revenue_projection (period: at least the last 6 months). 'what isn't selling' = unsold_products as kpi, then as table. 'who stopped ordering' = lapsed_customers. " +
        "from and to are YYYY-MM-DD, inclusive; leave both out for the last three complete months. compare (default true) adds the change against the period just before. " +
        "Never put a figure in title; every number comes from the server. The dashboard only reads: recording or changing anything stays with its own tool. Where the chat can draw screens, the dashboard appears there and chart bars open the orders behind them, so give the headline and what stands out rather than every number.",
      inputSchema: z.object({
        title: z.string().trim().min(3).max(80).describe("The dashboard's heading in the user's terms, such as 'Q3 2026 at a glance'."),
        from: isoDate.optional().describe("First day of the period, YYYY-MM-DD."),
        to: isoDate.optional().describe("Last day of the period, YYYY-MM-DD."),
        compare: z.boolean().default(true).describe("Compare headline figures with the period just before. Default true."),
        panels: z.array(panelSpec).min(1).max(MAX_PANELS).describe(`1 to ${MAX_PANELS} panels, top to bottom.`),
      }),
      outputSchema: z.object({
        title: z.string(),
        period: z.object({ from: z.string(), to: z.string() }).nullable(),
        compare: z.object({ from: z.string(), to: z.string() }).nullable(),
        panels: z.array(loosePanel).describe("Filled-in panels, in the order asked for."),
      }),
      annotations: readOnly,
      _meta: { ui: { resourceUri: widget("dashboard").uri } },
    },
    async ({ title, from, to, compare, panels }) => {
      const today = new Date().toISOString().slice(0, 10);
      const period = from || to ? { from: from ?? defaultPeriod(today).from, to: to ?? today } : defaultPeriod(today);
      if (period.from > period.to) {
        return { content: [{ type: "text", text: `The period is empty: from (${period.from}) is after to (${period.to}). Swap them or pick another range.` }], isError: true };
      }
      // Review fix (step 20): monthly charts hold at most 36 months, so a
      // longer period is refused plainly instead of silently losing months.
      const months = (Number(period.to.slice(0, 4)) - Number(period.from.slice(0, 4))) * 12 + Number(period.to.slice(5, 7)) - Number(period.from.slice(5, 7)) + 1;
      if (months > MAX_PERIOD_MONTHS) {
        return { content: [{ type: "text", text: `The period covers ${months} months; a dashboard shows at most ${MAX_PERIOD_MONTHS}. Pick a shorter range (from and to).` }], isError: true };
      }
      try {
        const dashboard = await buildDashboard(tenant, { title, ...period, compare, panels }, today);
        return { content: [{ type: "text", text: dashboardText(dashboard) }], structuredContent: dashboard };
      } catch (error) {
        if (error instanceof SpecError) return { content: [{ type: "text", text: error.message }], isError: true };
        return databaseUnavailable("show_sales_dashboard", tenant, error);
      }
    },
  );

  registerAppTool(
    server,
    "get_dashboard_panel",
    {
      title: "Open the orders behind a dashboard bar",
      description:
        "Used by the dashboard screen when the user clicks a chart bar: returns the orders of one month, one customer (exact email) or one product (exact SKU) as a table panel. Not for the model; use list_orders to show orders in the chat.",
      inputSchema: z.object({
        from: isoDate.optional().describe("First day of the dashboard's period, YYYY-MM-DD."),
        to: isoDate.optional().describe("Last day of the dashboard's period, YYYY-MM-DD."),
        panel: z
          .object({
            part: z.literal("table"),
            source: z.literal("orders"),
            month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "YYYY-MM").optional(),
            customer: z.email().max(254).optional(),
            product: z.string().trim().regex(/^[A-Za-z0-9-]{2,40}$/, "A SKU, such as OIL-CAN-5").optional(),
          })
          .refine((p) => [p.month, p.customer, p.product].filter(Boolean).length === 1, "Give exactly one of month, customer or product."),
      }),
      outputSchema: z.object({ panel: loosePanel }),
      annotations: readOnly,
      _meta: { ui: { resourceUri: widget("dashboard").uri, visibility: ["app"] } },
    },
    async ({ from, to, panel }) => {
      try {
        const out = await drillPanel(tenant, { from, to, month: panel.month, customer: panel.customer, product: panel.product });
        const text = out.part === "table" ? `${out.title}: ${out.rows.length} of ${out.total ?? out.rows.length} order(s).` : out.title;
        return { content: [{ type: "text", text }], structuredContent: { panel: out } };
      } catch (error) {
        return databaseUnavailable("get_dashboard_panel", tenant, error);
      }
    },
  );
}
