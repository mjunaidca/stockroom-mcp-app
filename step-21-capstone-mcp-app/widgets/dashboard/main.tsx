// Dashboard: the screen show_inventory_dashboard shows (SPEC.md 5, 6). The
// model picks which parts to show (kpis, low_stock, late_orders, slow_stock,
// value_by_supplier); the server fills each with this company's numbers.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { useStockroomWidget } from "../shared/useStockroomWidget";
import { count, money, textOf } from "../shared/format";
import { displayText } from "../shared/confirm";

type Dashboard = {
  currency: string;
  kpis?: { stock_value: number; products_low: number; open_pos: number; late_pos: number; awaiting_approval: number; count_needed: number };
  low_stock?: { sku: string; name: string; available: number; reorder_point: number; supplier: string | null }[];
  late_orders?: { po_number: string; supplier: string; expected_on: string; days_late: number; total: number }[];
  slow_stock?: { sku: string; name: string; on_hand: number; value: number; sold90: number }[];
  value_by_supplier?: { supplier: string; value: number }[];
};

function Tile({ label, value, alert }: { label: string; value: string; alert?: boolean }) {
  return (
    <div className="rounded-md border p-2">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`text-lg font-semibold tabular-nums ${alert ? "text-danger" : ""}`}>{value}</div>
    </div>
  );
}

function Table({ title, head, rows }: { title: string; head: string[]; rows: (string | number)[][] }) {
  if (!rows.length) return null;
  return (
    <section>
      <h2 className="mb-1 font-semibold">{title}</h2>
      <table className="w-full">
        <thead>
          <tr className="border-b text-left">
            {head.map((h) => (
              <th key={h} className="p-1">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b">
              {r.map((c, j) => (
                <td key={j} className={`p-1 ${typeof c === "number" ? "text-right tabular-nums" : ""}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function DashboardView() {
  const { error, result } = useStockroomWidget("dashboard");
  if (error) return <p className="p-3 text-danger">Could not connect: {error.message}</p>;
  if (!result) return <p className="p-3 text-muted-foreground">Loading the dashboard…</p>;
  const d = result.structuredContent as Dashboard | undefined;
  if (!d || result.isError) return <p className="p-3" role="alert">{displayText(textOf(result))}</p>;
  return (
    <div className="space-y-4 p-2 text-sm">
      {d.kpis && (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Tile label={`Stock value (${d.currency})`} value={money.format(d.kpis.stock_value)} />
          <Tile label="Products low" value={count.format(d.kpis.products_low)} alert={d.kpis.products_low > 0} />
          <Tile label="Open POs" value={count.format(d.kpis.open_pos)} />
          <Tile label="Late POs" value={count.format(d.kpis.late_pos)} alert={d.kpis.late_pos > 0} />
          <Tile label="Waiting for approval" value={count.format(d.kpis.awaiting_approval)} />
          <Tile label="Shelves to count" value={count.format(d.kpis.count_needed)} />
        </div>
      )}
      {d.low_stock && <Table title="Low stock" head={["SKU", "Product", "Available", "Reorder point", "Supplier"]} rows={d.low_stock.map((r) => [r.sku, r.name, r.available, r.reorder_point, r.supplier ?? "none"])} />}
      {d.late_orders && <Table title="Late purchase orders" head={["PO", "Supplier", "Expected", "Days late", "Total"]} rows={d.late_orders.map((r) => [r.po_number, r.supplier, r.expected_on, r.days_late, money.format(r.total)])} />}
      {d.slow_stock && <Table title="Slow stock (no sales in 90 days)" head={["SKU", "Product", "On hand", "Value", "Sold in 90 days"]} rows={d.slow_stock.map((r) => [r.sku, r.name, r.on_hand, money.format(r.value), r.sold90])} />}
      {d.value_by_supplier && <Table title="Stock value by supplier" head={["Supplier", "Value"]} rows={d.value_by_supplier.map((r) => [r.supplier, money.format(r.value)])} />}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DashboardView />
  </StrictMode>,
);
