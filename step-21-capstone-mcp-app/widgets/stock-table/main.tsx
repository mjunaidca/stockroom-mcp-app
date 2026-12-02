// StockTable: the screen check_stock shows (SPEC.md 6). One row per product:
// on hand, on order, the next delivery date, whether it is low, and the
// preferred supplier's current cost. "Add to
// draft" puts the item on the open draft PO for its preferred supplier
// (draft_purchase_order, through the host, under the same signed-in caller).
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { useStockroomWidget } from "../shared/useStockroomWidget";
import { count, money, textOf } from "../shared/format";
import { displayText } from "../shared/confirm";
import { runTool } from "../shared/actions";

type Item = {
  sku: string;
  name: string;
  unit: string;
  bin: string | null;
  on_hand: number;
  on_order: number;
  in_draft: number;
  available: number;
  next_expected: string | null;
  reorder_point: number;
  low: boolean;
  count_needed: boolean;
  preferred_supplier: string | null;
  unit_cost?: number | null;
  pack_size?: number;
};

function StockTable() {
  const { app, error, result } = useStockroomWidget("stock-table");
  const [qty, setQty] = useState<Record<string, number>>({});
  const [messages, setMessages] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  if (error) return <p className="p-3 text-danger">Could not connect: {error.message}</p>;
  if (!result) return <p className="p-3 text-muted-foreground">Loading stock…</p>;
  const items = (result.structuredContent?.items as Item[] | undefined) ?? null;
  if (!items || result.isError) return <p className="p-3" role="alert">{displayText(textOf(result))}</p>;
  if (items.length === 0) return <p className="p-3 text-muted-foreground">{displayText(textOf(result))}</p>;

  async function addToDraft(item: Item) {
    const n = qty[item.sku] ?? Math.max(1, item.reorder_point - item.available + 1);
    setBusy(item.sku);
    const r = await runTool(app, "draft_purchase_order", { supplier: item.preferred_supplier, lines: [{ sku: item.sku, qty: n }] });
    setMessages((m) => ({ ...m, [item.sku]: displayText(r.text) }));
    setBusy(null);
  }

  return (
    <div className="overflow-x-auto p-2">
      <table className="w-full text-sm">
        <caption className="mb-1 text-left text-muted-foreground">{items.length} product{items.length === 1 ? "" : "s"}</caption>
        <thead>
          <tr className="border-b text-left">
            <th className="p-1">SKU</th>
            <th className="p-1">Product</th>
            <th className="p-1 text-right">On hand</th>
            <th className="p-1 text-right">On order</th>
            <th className="p-1">Due</th>
            <th className="p-1 text-right">Cost</th>
            <th className="p-1">Reorder</th>
          </tr>
        </thead>
        <tbody>
          {items.map((i) => (
            <tr key={i.sku} className="border-b align-top">
              <td className="p-1 font-mono">{i.sku}</td>
              <td className="p-1">
                {i.name}
                {i.bin && <span className="text-muted-foreground"> · bin {i.bin}</span>}
                {i.count_needed && <span className="text-danger"> · count needed</span>}
              </td>
              <td className={`p-1 text-right tabular-nums ${i.low ? "font-semibold text-danger" : ""}`}>{count.format(i.on_hand)}</td>
              <td className="p-1 text-right tabular-nums">
                {count.format(i.on_order)}
                {i.in_draft > 0 && <span className="text-muted-foreground"> (+{count.format(i.in_draft)} draft)</span>}
              </td>
              <td className="p-1">{i.next_expected ?? "–"}</td>
              <td className="p-1 text-right tabular-nums">
                {i.unit_cost != null ? money.format(i.unit_cost) : "–"}
                {i.unit_cost != null && (i.pack_size ?? 1) > 1 && <span className="text-muted-foreground"> /{i.pack_size}pk</span>}
              </td>
              <td className="p-1">
                {i.preferred_supplier ? (
                  <span className="flex items-center gap-1">
                    <input
                      aria-label={`Quantity of ${i.sku} to add`}
                      type="number"
                      min={1}
                      className="w-16 rounded border bg-transparent px-1"
                      value={qty[i.sku] ?? Math.max(1, i.reorder_point - i.available + 1)}
                      onChange={(e) => setQty((q) => ({ ...q, [i.sku]: Math.max(1, Number(e.target.value) || 1) }))}
                    />
                    <button type="button" className="rounded-md border px-2 py-0.5 hover:bg-muted disabled:opacity-50" disabled={busy !== null} onClick={() => addToDraft(i)}>
                      {busy === i.sku ? "Adding…" : "Add to draft"}
                    </button>
                  </span>
                ) : (
                  <span className="text-muted-foreground">no supplier set</span>
                )}
                {messages[i.sku] && <p className="mt-1 text-xs text-muted-foreground">{messages[i.sku]}</p>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <StockTable />
  </StrictMode>,
);
