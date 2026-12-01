// OrdersTable: the screen list_orders shows in the chat (Step 09, prompt 4).
//
// It draws the page of orders the tool returned, lets the person sort it and
// fetch the next page. "Load more" calls list_orders again THROUGH THE HOST
// (app.callServerTool): the host sends the call to our /mcp with the same
// signed-in connection, so the server checks the token and the company
// exactly as it does for the model. The widget has no address of its own to
// call and no way to name a company.
//
// Step 19: the table itself is the shared table part (parts/DataTable).
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { useStockroomWidget, type ToolResult } from "../shared/useStockroomWidget";
import { textOf } from "../shared/format";
import type { Column, Row } from "../shared/dashboard-types";
import { DataTable } from "../shared/parts/DataTable";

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

const orderColumns: Column[] = [
  { key: "order_number", label: "Order", kind: "text" },
  { key: "order_date", label: "Date", kind: "date" },
  { key: "customer", label: "Customer", kind: "text" },
  { key: "city", label: "City", kind: "text" },
  { key: "lines", label: "Lines", kind: "count" },
  { key: "units", label: "Units", kind: "count" },
  { key: "total", label: "Total (PKR)", kind: "pkr" },
];

// structuredContent is the data; anything else (an error, an older server)
// falls back to the text the model got.
function pageFrom(result: ToolResult): Page | null {
  const data = result.structuredContent as Partial<Page> | undefined;
  return !result.isError && Array.isArray(data?.orders) ? (data as Page) : null;
}

function OrdersTable() {
  const { app, isConnected, error, input, result } = useStockroomWidget("orders-table");
  const [orders, setOrders] = useState<Order[]>([]);
  const [total, setTotal] = useState(0);
  const [cursor, setCursor] = useState<string | null>(null);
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
      <DataTable
        caption={`Showing ${orders.length} of ${total} order${total === 1 ? "" : "s"}, newest first`}
        columns={orderColumns}
        rows={orders as unknown as Row[]}
        rowKey={(row) => String(row.order_number)}
        footer={
          <>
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
          </>
        }
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
