// Step 21: the printable purchase order, GET /po/<number>?company=<id>
// (SPEC.md 3.3: send_purchase_order "returns a printable PO").
//
// A signed-in page, not a public link: the browser's Better Auth session says
// who is asking, and the company must be one they belong to (read fresh from
// D1, like every request). A PO number alone opens nothing: numbers are
// per company (PO-1 exists in every company), and guessing one is useless
// without being a member of that company. Everything printed is escaped.
import { auth } from "../../platform/auth/auth";
import { forTenant } from "../../platform/db";
import { currentTenant, requestIdFor } from "../../platform/tenant";
import { loadPo } from "./queries";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const page = (status: number, title: string, body: string) =>
  new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${esc(title)}</title>` +
      `<style>body{font:14px/1.4 system-ui,sans-serif;max-width:800px;margin:2rem auto;padding:0 1rem}table{width:100%;border-collapse:collapse}td,th{border-bottom:1px solid #8884;padding:4px;text-align:left}.n{text-align:right}@media print{button{display:none}}</style></head>` +
      `<body>${body}</body></html>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "private, no-store", "x-frame-options": "DENY" } },
  );

export async function printPurchaseOrder(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const poNumber = decodeURIComponent(url.pathname.slice("/po/".length));
  const orgId = url.searchParams.get("company") ?? "";
  if (!/^PO-[1-9][0-9]{0,8}$/i.test(poNumber) || !orgId) return page(404, "Not found", "<p>No such purchase order.</p>");
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    const signIn = new URL("/sign-in", url.origin);
    signIn.searchParams.set("next", url.pathname + url.search);
    return Response.redirect(signIn.toString(), 302);
  }
  const who = await currentTenant(orgId, session.user.id, requestIdFor(request));
  // The same answer for "not your company" and "no such PO": nothing tells
  // an outsider that the company or the PO exists.
  if (!who.ok) return page(404, "Not found", "<p>No such purchase order.</p>");
  const po = await forTenant(who.ctx, "read", (tx) => loadPo(tx, poNumber));
  if (!po || !["approved", "sent", "partly_received", "received"].includes(po.status)) return page(404, "Not found", "<p>No such purchase order.</p>");
  const rows = po.lines
    .map((l) => `<tr><td>${esc(l.sku)}</td><td>${esc(l.name)}</td><td class="n">${l.qtyOrdered}</td><td class="n">${l.unitCost.toFixed(2)}</td><td class="n">${(l.qtyOrdered * l.unitCost).toFixed(2)}</td></tr>`)
    .join("");
  return page(
    200,
    `${po.poNumber} ${po.supplier}`,
    `<button onclick="print()">Print</button><h1>Purchase order ${esc(po.poNumber)}</h1>` +
      `<p>To: <strong>${esc(po.supplier)}</strong><br>Date: ${esc(po.sentAt ?? po.createdAt)}${po.expectedOn ? `<br>Expected: ${esc(po.expectedOn)}` : ""}</p>` +
      `<table><thead><tr><th>SKU</th><th>Item</th><th class="n">Qty</th><th class="n">Unit cost</th><th class="n">Line total</th></tr></thead><tbody>${rows}</tbody></table>` +
      `<p class="n"><strong>Total ${po.total.toFixed(2)}</strong></p>`,
  );
}
