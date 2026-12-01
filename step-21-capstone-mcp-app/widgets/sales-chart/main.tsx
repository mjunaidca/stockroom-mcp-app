// SalesChart: the screen get_sales_summary shows in the chat (Step 09, prompt 5).
//
// Three tiles (orders, revenue, average order) and one bar chart of revenue
// by month, product or customer, drawn with plain HTML and CSS: no chart
// library, so the page stays small and takes the host's colours. Months read
// left to right as columns; products and customers read as ranked bars.
// A table with the same numbers sits under the chart for screen readers.
//
// Step 19: drawn with the shared parts (KPI cards and chart), the same ones
// the dashboard composes.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { useStockroomWidget, type ToolResult } from "../shared/useStockroomWidget";
import { textOf } from "../shared/format";
import { Kpi } from "../shared/parts/Kpi";
import { BarChart } from "../shared/parts/BarChart";

type Row = Record<string, string | number | null>;
type Summary = {
  group_by: "month" | "product" | "customer";
  from: string | null;
  to: string | null;
  totals: { orders: number; revenue: number; average_order_value: number; first_order: string | null; last_order: string | null };
  groups: Row[];
  truncated: boolean;
};

function summaryFrom(result: ToolResult): Summary | null {
  const data = result.structuredContent as Partial<Summary> | undefined;
  return !result.isError && data?.totals && Array.isArray(data.groups) ? (data as Summary) : null;
}

// The label for one bar, from the columns each grouping returns
// (src/sales/sales.ts: monthly_revenue, top_products, best_customers).
function labelOf(row: Row, by: Summary["group_by"]): string {
  if (by === "month") return String(row.month);
  if (by === "product") return `${row.name} (${row.sku})`;
  return `${row.customer}${row.city ? `, ${row.city}` : ""}`;
}

function SalesChart() {
  const { isConnected, error, result } = useStockroomWidget("sales-chart");
  if (error) return <p className="p-3 text-danger">Could not connect to the chat: {error.message}</p>;
  if (!isConnected || !result) return <p className="p-3 text-muted-foreground">Loading sales…</p>;
  const s = summaryFrom(result);
  if (!s) return <p className="p-3 text-danger" role="alert">{textOf(result)}</p>;
  if (s.totals.orders === 0) return <p className="p-3 text-muted-foreground">{textOf(result)}</p>;

  const bars = s.groups.map((row, i) => ({ key: String(row.month ?? row.sku ?? row.email ?? i), label: labelOf(row, s.group_by), value: Number(row.revenue ?? 0) }));
  const period = s.from || s.to ? `${s.from ?? "start"} to ${s.to ?? "now"}` : `all time (${s.totals.first_order} to ${s.totals.last_order})`;

  return (
    <div className="space-y-3 p-2">
      <Kpi
        items={[
          { label: "Orders", value: s.totals.orders, kind: "count" },
          { label: "Revenue (PKR)", value: s.totals.revenue, kind: "pkr" },
          { label: "Average order (PKR)", value: s.totals.average_order_value, kind: "pkr" },
        ]}
      />
      <div className="rounded-md border p-3">
        <BarChart
          caption={`Revenue by ${s.group_by}, ${period}${s.truncated ? ` (top ${bars.length})` : ""}`}
          layout={s.group_by === "month" ? "columns" : "ranked"}
          bars={bars}
        />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
