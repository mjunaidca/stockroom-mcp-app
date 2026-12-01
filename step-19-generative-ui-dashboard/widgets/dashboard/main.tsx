// Dashboard: the screen show_sales_dashboard draws (Step 19, generative UI).
//
// Approved parts (book lesson 20.10, pick A): the model chose WHICH parts and
// WHICH data sources; the server ran its own SQL for the caller's company and
// sent back filled-in panels. This page is only the registry: it maps each
// part name to a component and draws it. It never computes a figure.
//
// Drill-down (pick B2): a chart that allows it turns each bar into a button.
// A click asks the app-only tool get_dashboard_panel for "the orders behind
// this bar" THROUGH THE HOST, so it runs as the signed-in person, for their
// company, like any other call. The model never sees that tool; the widget
// tells the model what the person opened (updateModelContext), so a follow-up
// question in the chat knows what is on screen.
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { useStockroomWidget, type ToolResult } from "../shared/useStockroomWidget";
import { textOf } from "../shared/format";
import type { ChartBar, Dashboard, DrillRequest, Panel } from "../shared/dashboard-types";
import { BarChart } from "../shared/parts/BarChart";
import { DataTable } from "../shared/parts/DataTable";
import { Kpi } from "../shared/parts/Kpi";
import { ReportView } from "../shared/parts/ReportView";
import type { App } from "@modelcontextprotocol/ext-apps";

function dashboardFrom(result: ToolResult): Dashboard | null {
  const data = result.structuredContent as Partial<Dashboard> | undefined;
  return !result.isError && Array.isArray(data?.panels) ? (data as Dashboard) : null;
}

function panelFrom(result: ToolResult): Panel | null {
  const data = result.structuredContent as { panel?: Panel } | undefined;
  return !result.isError && data?.panel ? data.panel : null;
}

// What a click on a bar asks for.
function drillFor(panel: Extract<Panel, { part: "chart" }>, bar: ChartBar, period: Dashboard["period"]): DrillRequest {
  const by = panel.drill!.by;
  if (by === "month") return { panel: { part: "table", source: "orders", month: bar.key } };
  return { ...(period ?? {}), panel: { part: "table", source: "orders", [by]: bar.key } };
}

// The registry: one part name, one component. Nothing else can be drawn.
function PanelBody({ panel, onDrill }: { panel: Panel; onDrill?: (bar: ChartBar) => void }) {
  switch (panel.part) {
    case "kpi":
      return <Kpi items={panel.items} />;
    case "chart":
      return panel.bars.length === 0 ? (
        <p className="m-0 text-muted-foreground">No sales in this period.</p>
      ) : (
        <BarChart caption={panel.title} layout={panel.layout} bars={panel.bars} onSelect={panel.drill ? onDrill : undefined} />
      );
    case "table":
      return panel.rows.length === 0 ? (
        <p className="m-0 text-muted-foreground">Nothing to show.</p>
      ) : (
        <DataTable
          caption={panel.total !== undefined && panel.total > panel.rows.length ? `${panel.title}: ${panel.rows.length} of ${panel.total}` : panel.title}
          columns={panel.columns}
          rows={panel.rows}
          rowKey={(row, i) => String(row[panel.columns[0]?.key ?? ""] ?? i) + i}
        />
      );
    case "report":
      return panel.report ? <ReportView report={panel.report} /> : <p className="m-0 text-muted-foreground">No sales report has been started yet.</p>;
    case "error":
      return (
        <p className="m-0 text-danger" role="alert">
          {panel.message}
        </p>
      );
  }
}

function PanelCard({ panel, app, period }: { panel: Panel; app: App | null; period: Dashboard["period"] }) {
  const [drilled, setDrilled] = useState<{ label: string; panel: Panel } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function drill(bar: ChartBar) {
    if (!app || panel.part !== "chart" || !panel.drill) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = (await app.callServerTool({ name: "get_dashboard_panel", arguments: drillFor(panel, bar, period) })) as ToolResult;
      const next = panelFrom(result);
      if (!next) return setProblem(textOf(result));
      setDrilled({ label: bar.label, panel: next });
      // Best effort: not every host keeps widget context, and the screen
      // works without it.
      app
        .updateModelContext({ content: [{ type: "text", text: `The person opened "${next.title}" from the "${panel.title}" chart on the dashboard.` }] })
        .catch(() => undefined);
    } catch (e) {
      setProblem(`Could not open the orders: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  }

  // KPI rows sit on the page without a card of their own: they are the headline.
  if (panel.part === "kpi") return <PanelBody panel={panel} />;

  return (
    <section className="rounded-md border p-3" aria-busy={busy} data-drilled={drilled ? "" : undefined}>
      {panel.part !== "chart" && panel.part !== "table" && <h2 className="m-0 mb-2 text-sm font-medium">{panel.title}</h2>}
      {drilled ? (
        <div className="space-y-2">
          <button type="button" className="cursor-pointer text-xs text-primary hover:underline" onClick={() => setDrilled(null)}>
            ← Back to {panel.title}
          </button>
          <PanelBody panel={drilled.panel} />
        </div>
      ) : (
        <PanelBody panel={panel} onDrill={drill} />
      )}
      {busy && <p className="m-0 mt-2 text-xs text-muted-foreground">Loading orders…</p>}
      {problem && (
        <p className="m-0 mt-2 text-xs text-danger" role="alert">
          {problem}
        </p>
      )}
      {panel.note && !drilled && <p className="m-0 mt-2 text-xs text-muted-foreground">{panel.note}</p>}
    </section>
  );
}

function DashboardView() {
  const { app, isConnected, error, result } = useStockroomWidget("dashboard");
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);

  useEffect(() => {
    if (result) setDashboard(dashboardFrom(result));
  }, [result]);

  if (error) return <p className="p-3 text-danger">Could not connect to the chat: {error.message}</p>;
  if (!isConnected || !result) return <p className="p-3 text-muted-foreground">Building the dashboard…</p>;
  if (!dashboard) return <p className="p-3 text-danger" role="alert">{textOf(result)}</p>;

  return (
    <div className="space-y-3 p-2">
      <header>
        <h1 className="m-0 text-base font-semibold">{dashboard.title}</h1>
        {dashboard.period && (
          <div className="text-xs text-muted-foreground">
            {dashboard.period.from} to {dashboard.period.to}
            {dashboard.compare && `, compared with ${dashboard.compare.from} to ${dashboard.compare.to}`}
          </div>
        )}
      </header>
      {/* Charts and tables share a two-column grid on wide chats; KPI rows and
          reports take the full width. */}
      <div className="grid gap-3 md:grid-cols-2">
        {dashboard.panels.map((panel) => (
          // A chart opened into its orders takes the full width too (the table
          // needs the room); has-[] follows the panel's own state.
          <div key={panel.id} className={panel.part === "kpi" || panel.part === "report" || panel.part === "table" ? "md:col-span-2" : "has-[section[data-drilled]]:md:col-span-2"}>
            <PanelCard panel={panel} app={app ?? null} period={dashboard.period} />
          </div>
        ))}
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DashboardView />
  </StrictMode>,
);
