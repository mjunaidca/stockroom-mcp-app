// OrdersTable: the screen list_orders shows in the chat (Step 09, prompt 4).
//
// It draws the page of orders the tool returned, lets the person sort it and
// fetch the next page. "Load more" calls list_orders again THROUGH THE HOST
// (app.callServerTool): the host sends the call to our /mcp with the same
// signed-in connection, so the server checks the token and the company
// exactly as it does for the model. The widget has no address of its own to
// call and no way to name a company.
import { StrictMode, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { useStockroomWidget, type ToolResult } from "../shared/useStockroomWidget";

type Order = {
  order_number: string;
  order_date: string;
  customer: string;
  city: string;
  lines: number;
  units: number;
  total: number;
};
type Page = { orders: Order[]; total_matching: number; next_cursor: string | null };
type SortKey = keyof Order;

const columns: { key: SortKey; label: string; numeric?: boolean }[] = [
  { key: "order_number", label: "Order" },
  { key: "order_date", label: "Date" },
  { key: "customer", label: "Customer" },
  { key: "city", label: "City" },
  { key: "lines", label: "Lines", numeric: true },
  { key: "units", label: "Units", numeric: true },
  { key: "total", label: "Total (PKR)", numeric: true },
];

const pkr = new Intl.NumberFormat("en-PK", { maximumFractionDigits: 0 });

// structuredContent is the data; anything else (an error, an older server)
// falls back to the text the model got.
function pageFrom(result: ToolResult): Page | null {
  const data = result.structuredContent as Partial<Page> | undefined;
  return !result.isError && Array.isArray(data?.orders) ? (data as Page) : null;
}

function textOf(result: ToolResult): string {
  return result.content?.find((c) => c.type === "text")?.text ?? "Something went wrong.";
}

function OrdersTable() {
  const { app, isConnected, error, input, result } = useStockroomWidget("orders-table");
  const [orders, setOrders] = useState<Order[]>([]);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // A new result from the model's call replaces whatever was shown.
  useEffect(() => {
    const page = result && pageFrom(result);
    if (!page) return;
    setOrders(page.orders);
    setTotal(page.total_matching);
    setCursor(page.next_cursor);
    setLoadError(null);
  }, [result]);

  const sorted = useMemo(() => {
    if (!sort) return orders; // the server's order: newest first
    const dir = sort.desc ? -1 : 1;
    return [...orders].sort((a, b) => (a[sort.key] < b[sort.key] ? -dir : a[sort.key] > b[sort.key] ? dir : 0));
  }, [orders, sort]);

  async function loadMore() {
    if (!app || !cursor) return;
    setLoading(true);
    setLoadError(null);
    try {
      // Same filters the model chose, plus the cursor: the tool's own paging
      // rule ("call again with the SAME filters and cursor").
      const next = (await app.callServerTool({ name: "list_orders", arguments: { ...input, cursor } })) as ToolResult;
      const page = pageFrom(next);
      if (!page) return setLoadError(textOf(next));
      setOrders((shown) => [...shown, ...page.orders]);
      setTotal(page.total_matching);
      setCursor(page.next_cursor);
    } catch (e) {
      setLoadError(`Could not load more orders: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoading(false);
    }
  }

  if (error) return <p className="p-3 text-danger">Could not connect to the chat: {error.message}</p>;
  if (!isConnected || !result) return <p className="p-3 text-muted-foreground">Loading orders…</p>;
  if (!pageFrom(result)) return <p className="p-3 text-danger" role="alert">{textOf(result)}</p>;
  if (orders.length === 0) return <p className="p-3 text-muted-foreground">No orders match these filters.</p>;

  return (
    <div className="p-2">
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full border-collapse text-left tabular-nums">
          <caption className="px-3 py-2 text-left text-muted-foreground">
            Showing {orders.length} of {total} order{total === 1 ? "" : "s"}
            {sort ? "" : ", newest first"}
          </caption>
          <thead className="bg-muted">
            <tr>
              {columns.map((c) => {
                const active = sort?.key === c.key;
                return (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={active ? (sort!.desc ? "descending" : "ascending") : "none"}
                    className={`px-3 py-2 font-medium whitespace-nowrap ${c.numeric ? "text-right" : ""}`}
                  >
                    <button
                      type="button"
                      className="cursor-pointer hover:underline"
                      onClick={() => setSort({ key: c.key, desc: active ? !sort!.desc : !!c.numeric })}
                    >
                      {c.label}
                      {active ? (sort!.desc ? " ↓" : " ↑") : ""}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.map((o) => (
              <tr key={o.order_number} className="border-t">
                <td className="px-3 py-1.5 font-medium whitespace-nowrap">{o.order_number}</td>
                <td className="px-3 py-1.5 whitespace-nowrap">{o.order_date}</td>
                <td className="px-3 py-1.5">{o.customer}</td>
                <td className="px-3 py-1.5">{o.city}</td>
                <td className="px-3 py-1.5 text-right">{o.lines}</td>
                <td className="px-3 py-1.5 text-right">{o.units}</td>
                <td className="px-3 py-1.5 text-right">{pkr.format(o.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {loadError && (
        <p className="mt-2 text-danger" role="alert">
          {loadError}
        </p>
      )}
      {cursor && (
        <button
          type="button"
          onClick={loadMore}
          disabled={loading}
          className="mt-2 rounded-md border px-3 py-1.5 hover:bg-muted disabled:opacity-50"
        >
          {loading ? "Loading…" : "Load more"}
        </button>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
