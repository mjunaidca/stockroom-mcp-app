// OrderForm: the screen prepare_order shows in the chat (Step 09, prompt 5).
//
// prepare_order only READ the company's customers and products to fill the
// dropdowns, and pre-filled what the model already knew (draft), matched on
// the server against this company's own lists. The write happens here, when the person presses Submit: the form
// calls create_order THROUGH THE HOST (app.callServerTool). The host sends it
// over the user's own signed-in connection, so our server checks the token,
// the company and the role exactly as for a call from the model, and
// create_order's own rules still apply (known customer, known SKUs, today's
// price, one transaction, the 10-minute duplicate guard).
//
// Pressing Submit is the confirmation (Muhammad's pick 5A): a person chose
// every field and clicked. Step 16 adds a server-side confirmation.
//
// The model did not see the click, so after an order is recorded the form
// tells it (app.updateModelContext), and the conversation can carry on
// ("email the customer about SO-1234").
import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { useStockroomWidget, type ToolResult } from "../shared/useStockroomWidget";
import { pkr, textOf } from "../shared/format";

type Customer = { email: string; name: string; city: string };
type Product = { sku: string; name: string; list_price: number };
type Draft = { customer_email: string | null; items: { sku: string; quantity: number }[]; notes: string[] };
type Options = { customers: Customer[]; products: Product[]; truncated: boolean; draft?: Draft };
type Line = { sku: string; quantity: number };
type Created = {
  order_number: string;
  order_date: string;
  customer: string;
  city: string;
  lines: { sku: string; name: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
  duplicate: boolean;
  large_order: boolean;
};

// The same limits create_order's schema enforces, so the form can't build
// an order the server would refuse for its shape.
const MAX_LINES = 25;
const MAX_QUANTITY = 100_000;

function optionsFrom(result: ToolResult): Options | null {
  const data = result.structuredContent as Partial<Options> | undefined;
  return !result.isError && Array.isArray(data?.customers) && Array.isArray(data?.products) ? (data as Options) : null;
}

// Inputs share a look; each sets its own width.
const field = "rounded-md border bg-transparent px-2 py-1.5";

function OrderForm() {
  const { app, isConnected, error, result } = useStockroomWidget("order-form");
  const options = result ? optionsFrom(result) : null;
  const [customer, setCustomer] = useState("");
  const [lines, setLines] = useState<Line[]>([{ sku: "", quantity: 1 }]);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);

  // A fresh form, pre-filled from the draft, whenever the model opens it.
  useEffect(() => {
    const draft = result ? optionsFrom(result)?.draft : undefined;
    setCustomer(draft?.customer_email ?? "");
    setLines(draft?.items.length ? draft.items.map((i) => ({ ...i })) : [{ sku: "", quantity: 1 }]);
    setCreated(null);
    setProblem(null);
  }, [result]);

  const price = useMemo(() => new Map(options?.products.map((p) => [p.sku, p.list_price]) ?? []), [options]);
  const chosen = lines.filter((l) => l.sku);
  const estimate = chosen.reduce((sum, l) => sum + (price.get(l.sku) ?? 0) * l.quantity, 0);
  const skus = chosen.map((l) => l.sku);
  const repeated = skus.length !== new Set(skus).size;
  const ready = !!customer && chosen.length > 0 && !repeated && lines.every((l) => l.quantity >= 1 && l.quantity <= MAX_QUANTITY);

  const setLine = (i: number, change: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...change } : l)));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!app || !ready || sending) return;
    setSending(true);
    setProblem(null);
    try {
      const reply = (await app.callServerTool({
        name: "create_order",
        arguments: { customer_email: customer, items: chosen },
      })) as ToolResult;
      const order = reply.structuredContent as Created | undefined;
      if (reply.isError || !order?.order_number) return setProblem(textOf(reply));
      setCreated(order);
      // Tell the model what happened in the form. Not every host supports
      // this yet; the order is recorded either way.
      await app
        .updateModelContext({
          content: [
            {
              type: "text",
              text: order.duplicate
                ? `In the order form, the user submitted an order identical to ${order.order_number}, recorded minutes ago; no second order was added.`
                : `In the order form, the user recorded ${order.order_number} for ${order.customer}: ${order.lines.length} line(s), total ${order.total} PKR.`,
            },
          ],
        })
        .catch(() => undefined);
    } catch (e) {
      setProblem(`The order was not sent: ${e instanceof Error ? e.message : String(e)}. Nothing was recorded; try again.`);
    } finally {
      setSending(false);
    }
  }

  if (error) return <p className="p-3 text-danger">Could not connect to the chat: {error.message}</p>;
  if (!isConnected || !result) return <p className="p-3 text-muted-foreground">Opening the order form…</p>;
  if (!options) return <p className="p-3 text-danger" role="alert">{textOf(result)}</p>;
  if (options.customers.length === 0 || options.products.length === 0) {
    return <p className="p-3 text-muted-foreground">Your company has no customers or products yet, so there is nothing to order.</p>;
  }

  if (created) {
    return (
      <div className="space-y-2 p-3" role="status">
        <p className={`font-semibold ${created.duplicate ? "" : "text-success"}`}>
          {created.duplicate
            ? `Not recorded again: ${created.order_number} is the same order, recorded a few minutes ago.`
            : `Recorded ${created.order_number} for ${created.customer} (${created.city}) on ${created.order_date}.`}
        </p>
        <ul className="m-0 list-none space-y-0.5 p-0 tabular-nums">
          {created.lines.map((l) => (
            <li key={l.sku}>
              {l.quantity} × {l.name} at {pkr.format(l.unit_price)} = {pkr.format(l.line_total)} PKR
            </li>
          ))}
        </ul>
        <p className="font-semibold tabular-nums">Total: {pkr.format(created.total)} PKR</p>
        {created.large_order && <p className="text-danger">This is a large order for your company.</p>}
        <button type="button" className="rounded-md border px-3 py-1.5 hover:bg-muted" onClick={() => setCreated(null)}>
          Enter another order
        </button>
      </div>
    );
  }

  return (
    <form className="space-y-3 p-3" onSubmit={submit}>
      {options.draft && options.draft.notes.length > 0 && (
        <ul className="m-0 list-none space-y-0.5 rounded-md border p-2 text-muted-foreground">
          {options.draft.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
      <label className="block space-y-1">
        <span className="font-medium">Customer</span>
        <select className={`${field} w-full`} value={customer} onChange={(e) => setCustomer(e.target.value)} required>
          <option value="">Choose a customer…</option>
          {options.customers.map((c) => (
            <option key={c.email} value={c.email}>
              {c.name}, {c.city}
            </option>
          ))}
        </select>
      </label>

      <fieldset className="m-0 space-y-2 border-0 p-0">
        <legend className="mb-1 font-medium">Products</legend>
        {lines.map((line, i) => (
          <div key={i} className="flex items-center gap-2">
            <select
              aria-label={`Product, line ${i + 1}`}
              className={`${field} min-w-0 flex-1`}
              value={line.sku}
              onChange={(e) => setLine(i, { sku: e.target.value })}
            >
              <option value="">Choose a product…</option>
              {options.products.map((p) => (
                <option key={p.sku} value={p.sku}>
                  {p.name} ({p.sku}), {pkr.format(p.list_price)} PKR
                </option>
              ))}
            </select>
            <input
              aria-label={`Quantity, line ${i + 1}`}
              className={`${field} w-24 shrink-0 tabular-nums`}
              type="number"
              min={1}
              max={MAX_QUANTITY}
              step={1}
              value={line.quantity}
              onChange={(e) => setLine(i, { quantity: Math.trunc(Number(e.target.value)) })}
            />
            <button
              type="button"
              aria-label={`Remove line ${i + 1}`}
              className="rounded-md border px-2 py-1.5 hover:bg-muted disabled:opacity-40"
              disabled={lines.length === 1}
              onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}
            >
              ✕
            </button>
          </div>
        ))}
        {lines.length < MAX_LINES && (
          <button type="button" className="rounded-md border px-3 py-1.5 hover:bg-muted" onClick={() => setLines((ls) => [...ls, { sku: "", quantity: 1 }])}>
            Add a product
          </button>
        )}
        {repeated && <p className="text-danger">Each product can appear once; add the quantities together instead.</p>}
      </fieldset>

      {options.truncated && <p className="text-muted-foreground">Only the first customers and products by name are listed. For others, ask in the chat.</p>}

      <div className="flex items-center justify-between gap-2 border-t pt-3">
        <span className="tabular-nums text-muted-foreground">Estimate at today's prices: {pkr.format(estimate)} PKR</span>
        <button type="submit" disabled={!ready || sending} className="rounded-md bg-primary px-4 py-1.5 font-medium text-background disabled:opacity-50">
          {sending ? "Recording…" : "Record order"}
        </button>
      </div>
      {problem && (
        <p className="text-danger" role="alert">
          {problem}
        </p>
      )}
    </form>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrderForm />
  </StrictMode>,
);
