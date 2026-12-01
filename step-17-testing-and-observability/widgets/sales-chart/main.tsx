// SalesChart: the screen get_sales_summary shows in the chat (Step 09, prompt 5).
//
// Three tiles (orders, revenue, average order) and one bar chart of revenue
// by month, product or customer, drawn with plain HTML and CSS: no chart
// library, so the page stays small and takes the host's colours. Months read
// left to right as columns; products and customers read as ranked bars.
// A table with the same numbers sits under the chart for screen readers.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { useStockroomWidget, type ToolResult } from "../shared/useStockroomWidget";
import { compact, pkr, textOf } from "../shared/format";

// "2026-03" as "Mar", with the year under January (and the first month), so
// a year of columns reads Dec 2025, Jan 2026, Feb, Mar, ...
const monthName = new Intl.DateTimeFormat("en", { month: "short", timeZone: "UTC" });
function monthLabel(month: string, first: boolean): { name: string; year: string | null } {
  const date = new Date(`${month}-01T00:00:00Z`);
  return { name: monthName.format(date), year: first || month.endsWith("-01") ? month.slice(0, 4) : null };
}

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
// (src/sales.ts: monthly_revenue, top_products, best_customers).
function labelOf(row: Row, by: Summary["group_by"]): string {
  if (by === "month") return String(row.month);
  if (by === "product") return `${row.name} (${row.sku})`;
  return `${row.customer}${row.city ? `, ${row.city}` : ""}`;
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border px-3 py-2">
      <div className="text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function SalesChart() {
  const { isConnected, error, result } = useStockroomWidget("sales-chart");
  if (error) return <p className="p-3 text-danger">Could not connect to the chat: {error.message}</p>;
  if (!isConnected || !result) return <p className="p-3 text-muted-foreground">Loading sales…</p>;
  const s = summaryFrom(result);
  if (!s) return <p className="p-3 text-danger" role="alert">{textOf(result)}</p>;
  if (s.totals.orders === 0) return <p className="p-3 text-muted-foreground">{textOf(result)}</p>;

  const bars = s.groups.map((row) => ({ label: labelOf(row, s.group_by), revenue: Number(row.revenue ?? 0) }));
  const max = Math.max(...bars.map((b) => b.revenue), 1);
  const period = s.from || s.to ? `${s.from ?? "start"} to ${s.to ?? "now"}` : `all time (${s.totals.first_order} to ${s.totals.last_order})`;

  return (
    <div className="space-y-3 p-2">
      <div className="grid grid-cols-3 gap-2">
        <Tile label="Orders" value={pkr.format(s.totals.orders)} />
        <Tile label="Revenue (PKR)" value={compact.format(s.totals.revenue)} />
        <Tile label="Average order (PKR)" value={compact.format(s.totals.average_order_value)} />
      </div>

      <figure className="m-0 rounded-md border p-3">
        <figcaption className="mb-2 text-muted-foreground">
          Revenue by {s.group_by}, {period}
          {s.truncated ? ` (top ${bars.length})` : ""}
        </figcaption>
        {s.group_by === "month" ? (
          // Columns: time runs left to right.
          <div className="flex h-44 gap-1" aria-hidden="true">
            {bars.map((b, i) => {
              const m = monthLabel(b.label, i === 0);
              return (
                <div key={b.label} className="flex h-full flex-1 flex-col items-center" title={`${b.label}: ${pkr.format(b.revenue)} PKR`}>
                  {/* The bar's own area, so 100% means the tallest bar, not bar plus labels. */}
                  <div className="flex w-full flex-1 items-end">
                    <div className="w-full rounded-t-sm bg-primary" style={{ height: `${(b.revenue / max) * 100}%` }} />
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">{m.name}</div>
                  <div className="h-4 text-xs text-muted-foreground">{m.year}</div>
                </div>
              );
            })}
          </div>
        ) : (
          // Ranked bars: biggest first, the label on its own line so long
          // product and customer names never squeeze the bar.
          <div className="space-y-1.5" aria-hidden="true">
            {bars.map((b) => (
              <div key={b.label} title={`${b.label}: ${pkr.format(b.revenue)} PKR`}>
                <div className="flex justify-between gap-2 text-xs">
                  <span className="truncate">{b.label}</span>
                  <span className="tabular-nums text-muted-foreground">{compact.format(b.revenue)}</span>
                </div>
                <div className="h-2 rounded-sm bg-muted">
                  <div className="h-2 rounded-sm bg-primary" style={{ width: `${(b.revenue / max) * 100}%` }} />
                </div>
              </div>
            ))}
          </div>
        )}
        {/* The same numbers for screen readers, which can't see the bars. */}
        <table className="sr-only">
          <caption>Revenue by {s.group_by}</caption>
          <thead>
            <tr>
              <th scope="col">{s.group_by}</th>
              <th scope="col">Revenue (PKR)</th>
            </tr>
          </thead>
          <tbody>
            {bars.map((b) => (
              <tr key={b.label}>
                <td>{b.label}</td>
                <td>{pkr.format(b.revenue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </figure>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <SalesChart />
  </StrictMode>,
);
