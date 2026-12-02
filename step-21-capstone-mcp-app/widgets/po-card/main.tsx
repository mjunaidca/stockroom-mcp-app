// PoCard: one purchase order (SPEC.md 6), shown by the PO tools. The buttons
// are the actions the SERVER says this person may take now (`actions`, from
// the same rules every PO tool asks), so the card never offers a move the
// server would refuse. Print opens the signed-in printable page through the
// host (ui/open-link), never inside the chat.
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { useStockroomWidget, type ToolResult } from "../shared/useStockroomWidget";
import { count, money, textOf } from "../shared/format";
import { runTool } from "../shared/actions";
import { displayText, pendingConfirmation, type PendingConfirmation } from "../shared/confirm";

type Po = {
  po_number: string;
  supplier: string;
  status: string;
  late: boolean;
  expected_on: string | null;
  total: number;
  lines: { sku: string; name: string; qty_ordered: number; qty_received: number; unit_cost: number }[];
  actions: ("submit" | "approve" | "reject" | "send")[];
  print_url: string | null;
};

const poOf = (r: ToolResult | null) => (r && !r.isError ? ((r.structuredContent?.po as Po | undefined) ?? null) : null);

function PoCard() {
  const { app, error, result } = useStockroomWidget("po-card");
  const [po, setPo] = useState<Po | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  // A confirmation the server asked for: shown as a question, never as the
  // model-facing text with its code (see ../shared/confirm.ts).
  const [pending, setPending] = useState<(PendingConfirmation & { name: string; args: Record<string, unknown> }) | null>(null);
  const [typed, setTyped] = useState("");
  useEffect(() => setPo(poOf(result)), [result]);
  if (error) return <p className="p-3 text-danger">Could not connect: {error.message}</p>;
  if (!result) return <p className="p-3 text-muted-foreground">Loading the purchase order…</p>;
  if (!po) {
    // The model's own call needs a confirmation: the question is for the
    // person, the code and instructions are for the model (it has them in the
    // text content). The card shows only the question.
    const ask = pendingConfirmation(textOf(result));
    if (ask) return <p className="p-3" role="status">Waiting for your confirmation in the chat: {ask.summary}</p>;
    return <p className="p-3" role="alert">{textOf(result)}</p>;
  }

  async function act(name: string, args: Record<string, unknown>) {
    setBusy(true);
    const r = await runTool(app, name, { po_number: po!.po_number, ...args });
    const ask = pendingConfirmation(r.text);
    if (ask) {
      setPending({ ...ask, name, args });
      setTyped("");
      setMessage(null);
    } else {
      setPending(null);
      setMessage(displayText(r.text));
    }
    const next = poOf(r.result ?? null);
    if (next) setPo(next);
    setBusy(false);
  }

  async function confirm() {
    if (!pending) return;
    const { name, args, code } = pending;
    await act(name, { ...args, confirmation_code: code, ...(pending.typed !== null && { confirm_text: typed }) });
  }

  async function print() {
    if (!app || !po?.print_url) return;
    const { isError } = await app.openLink({ url: po.print_url });
    setMessage(isError ? `Open ${po.print_url} in your browser.` : "Opened the printable PO in your browser.");
  }

  return (
    <section className="space-y-2 p-3 text-sm">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold">
          {po.po_number} · {po.supplier}
        </h2>
        <span className={po.late ? "font-semibold text-danger" : "text-muted-foreground"}>
          {po.status.replace("_", " ")}
          {po.expected_on ? ` · due ${po.expected_on}` : ""}
          {po.late ? " · LATE" : ""}
        </span>
      </header>
      <table className="w-full">
        <thead>
          <tr className="border-b text-left">
            <th className="p-1">SKU</th>
            <th className="p-1">Item</th>
            <th className="p-1 text-right">Ordered</th>
            <th className="p-1 text-right">Received</th>
            <th className="p-1 text-right">Unit cost</th>
          </tr>
        </thead>
        <tbody>
          {po.lines.map((l) => (
            <tr key={l.sku} className="border-b">
              <td className="p-1 font-mono">{l.sku}</td>
              <td className="p-1">{l.name}</td>
              <td className="p-1 text-right tabular-nums">{count.format(l.qty_ordered)}</td>
              <td className="p-1 text-right tabular-nums">{count.format(l.qty_received)}</td>
              <td className="p-1 text-right tabular-nums">{money.format(l.unit_cost)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-right font-semibold">Total {money.format(po.total)}</p>
      <div className="flex flex-wrap items-center gap-2">
        {po.actions.includes("submit") && <button type="button" className="rounded-md border px-3 py-1 hover:bg-muted" disabled={busy} onClick={() => act("submit_purchase_order", {})}>Submit</button>}
        {po.actions.includes("approve") && <button type="button" className="rounded-md border px-3 py-1 hover:bg-muted" disabled={busy} onClick={() => act("approve_purchase_order", { decision: "approve" })}>Approve</button>}
        {po.actions.includes("reject") && (
          <>
            <input aria-label="Reason for rejecting" placeholder="Reason to reject" className="rounded border bg-transparent px-2 py-1" value={reason} onChange={(e) => setReason(e.target.value)} />
            <button type="button" className="rounded-md border px-3 py-1 hover:bg-muted" disabled={busy || !reason.trim()} onClick={() => act("approve_purchase_order", { decision: "reject", reason })}>Reject</button>
          </>
        )}
        {po.actions.includes("send") && <button type="button" className="rounded-md border px-3 py-1 hover:bg-muted" disabled={busy} onClick={() => act("send_purchase_order", {})}>Mark sent</button>}
        {po.print_url && <button type="button" className="rounded-md border px-3 py-1 hover:bg-muted" onClick={print}>Print</button>}
      </div>
      {pending && (
        <div role="alertdialog" aria-label="Confirm" className="space-y-2 rounded-md border p-2">
          <p className="font-medium">Waiting for your confirmation</p>
          <p>{pending.summary}</p>
          {pending.typed !== null && (
            <input aria-label={`Type ${pending.typed} to confirm`} placeholder={`Type ${pending.typed}`} className="rounded border bg-transparent px-2 py-1" value={typed} onChange={(e) => setTyped(e.target.value)} />
          )}
          <div className="flex gap-2">
            <button type="button" className="rounded-md border px-3 py-1 hover:bg-muted" disabled={busy || (pending.typed !== null && !typed.trim())} onClick={confirm}>Confirm</button>
            <button type="button" className="rounded-md border px-3 py-1 hover:bg-muted" disabled={busy} onClick={() => { setPending(null); setMessage("Not confirmed. Nothing was changed."); }}>Cancel</button>
          </div>
        </div>
      )}
      {message && <p className="text-xs text-muted-foreground">{message}</p>}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <PoCard />
  </StrictMode>,
);
