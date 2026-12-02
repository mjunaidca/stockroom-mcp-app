// ReorderForm: the screen review_reorders shows (SPEC.md 3.2, 6). Lines are
// grouped by supplier, each with its reason; the quantities can be edited,
// and "Create draft" sends that supplier's lines to draft_purchase_order
// (through the host, as the signed-in caller). The draft is not sent: a
// person still submits it, and an admin approves it above the limit.
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { useStockroomWidget } from "../shared/useStockroomWidget";
import { count, money, textOf } from "../shared/format";
import { displayText } from "../shared/confirm";
import { runTool } from "../shared/actions";

type Line = { sku: string; name: string; qty: number; pack_size: number; unit_cost: number | null; reason: string };
type Group = { supplier: string; lines: Line[]; total: number; gap_to_min_order: number; gap_to_free_freight: number | null; reason: string };
type Review = { suppliers: Group[]; no_supplier_set: Line[]; currency: string };

function ReorderForm() {
  const { app, error, result } = useStockroomWidget("reorder-form");
  const [qty, setQty] = useState<Record<string, number>>({});
  const [done, setDone] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const review = result && !result.isError ? (result.structuredContent as Review | undefined) : undefined;
  useEffect(() => {
    if (!review) return;
    setQty(Object.fromEntries(review.suppliers.flatMap((g) => g.lines.map((l) => [`${g.supplier}|${l.sku}`, l.qty]))));
  }, [result]);
  if (error) return <p className="p-3 text-danger">Could not connect: {error.message}</p>;
  if (!result) return <p className="p-3 text-muted-foreground">Loading the reorder review…</p>;
  if (!review?.suppliers) return <p className="p-3" role="alert">{displayText(textOf(result))}</p>;
  if (review.suppliers.length === 0 && review.no_supplier_set.length === 0) return <p className="p-3 text-muted-foreground">Nothing needs reordering right now.</p>;

  async function createDraft(g: Group) {
    setBusy(g.supplier);
    const lines = g.lines.map((l) => ({ sku: l.sku, qty: qty[`${g.supplier}|${l.sku}`] ?? l.qty })).filter((l) => l.qty > 0);
    const r = await runTool(app, "draft_purchase_order", { supplier: g.supplier, lines });
    setDone((d) => ({ ...d, [g.supplier]: displayText(r.text) }));
    setBusy(null);
  }

  return (
    <div className="space-y-4 p-2 text-sm">
      {review.suppliers.map((g) => (
        <section key={g.supplier} className="rounded-md border p-2">
          <header className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-semibold">{g.supplier}</h2>
            <span className="text-muted-foreground">{g.reason}</span>
          </header>
          <table className="w-full">
            <tbody>
              {g.lines.map((l) => (
                <tr key={l.sku} className="border-t align-top">
                  <td className="p-1 font-mono">{l.sku}</td>
                  <td className="p-1">
                    {l.name}
                    <p className="text-xs text-muted-foreground">{l.reason}</p>
                  </td>
                  <td className="p-1 text-right">
                    <input
                      aria-label={`Quantity of ${l.sku}`}
                      type="number"
                      min={0}
                      step={l.pack_size}
                      className="w-20 rounded border bg-transparent px-1 text-right"
                      value={qty[`${g.supplier}|${l.sku}`] ?? l.qty}
                      onChange={(e) => setQty((q) => ({ ...q, [`${g.supplier}|${l.sku}`]: Math.max(0, Number(e.target.value) || 0) }))}
                    />
                  </td>
                  <td className="p-1 text-right tabular-nums">{l.unit_cost === null ? "–" : money.format(l.unit_cost)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-2 flex items-center gap-2">
            <button type="button" className="rounded-md border px-3 py-1 hover:bg-muted disabled:opacity-50" disabled={busy !== null} onClick={() => createDraft(g)}>
              {busy === g.supplier ? "Creating…" : "Create draft"}
            </button>
            {done[g.supplier] && <span className="text-xs text-muted-foreground">{done[g.supplier]}</span>}
          </div>
        </section>
      ))}
      {review.no_supplier_set.length > 0 && (
        <section className="rounded-md border p-2">
          <h2 className="font-semibold">No supplier set (can't be drafted)</h2>
          <ul>
            {review.no_supplier_set.map((l) => (
              <li key={l.sku}>
                <span className="font-mono">{l.sku}</span> {l.name}: {count.format(l.qty)} suggested. {l.reason}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ReorderForm />
  </StrictMode>,
);
