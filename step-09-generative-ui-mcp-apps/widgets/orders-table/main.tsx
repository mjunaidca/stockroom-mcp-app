// OrdersTable: the screen list_orders shows in the chat.
// Prompt 3 only proves the build and the connection to the host; prompt 4
// turns this into the real table.
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { useStockroomWidget } from "../shared/useStockroomWidget";

function OrdersTable() {
  const { isConnected, error, result } = useStockroomWidget("orders-table");
  if (error) return <p className="p-3 text-danger">Could not connect to the chat: {error.message}</p>;
  if (!isConnected) return <p className="p-3 text-muted-foreground">Connecting…</p>;
  if (!result) return <p className="p-3 text-muted-foreground">Loading orders…</p>;
  const text = result.content?.find((c) => c.type === "text")?.text ?? "";
  return <pre className="p-3 whitespace-pre-wrap">{text}</pre>;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OrdersTable />
  </StrictMode>,
);
