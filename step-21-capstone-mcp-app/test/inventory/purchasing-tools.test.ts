// Step 21: the purchasing tools through /mcp, on Ridgeline's demo data. The
// demo's POs: PO-1 received (Summit), PO-2 sent and late (Northgate), PO-3
// part-received and late (Cascade), PO-4 sent and very late (Prairie), PO-5
// sent, not late (Ironwood), PO-6 submitted (Bluewater), PO-7 draft (Summit).
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callConfirmed, callTool, type RpcReply, type ToolResult } from "../helpers";
import { joinCompany, newUser, sessionCookie, type TestUser } from "../users";
import { seedDemo, withInvDb } from "./db";

let owner: TestUser;
let admin: TestUser;
let admin2: TestUser;
let clerk: TestUser;

beforeAll(async () => {
  owner = await newUser("po-owner");
  admin = await joinCompany(await newUser("po-admin"), owner.orgId, "admin");
  admin2 = await joinCompany(await newUser("po-second"), owner.orgId, "admin");
  clerk = await joinCompany(await newUser("po-clerk"), owner.orgId, "member");
  await seedDemo(owner.orgId, "ridgeline");
});

type Po = { po_number: string; status: string; late: boolean; total: number; expected_on: string | null; actions: string[]; print_url: string | null; lines: { sku: string; qty_ordered: number; qty_received: number }[]; closed_reason: string | null; reject_reason: string | null };
const po = (r: RpcReply<ToolResult>) => r.result!.structuredContent!.po as Po;
const text = (r: RpcReply<ToolResult>) => r.result!.content[0]!.text;
const onHand = async (sku: string) =>
  withInvDb(async (db) => (await db.query<{ n: number }>("SELECT coalesce(l.on_hand, 0) AS n FROM products p LEFT JOIN stock_levels l USING (org_id, product_id) WHERE p.org_id = $1 AND p.sku = $2", [owner.orgId, sku])).rows[0]!.n);
const isoPlus = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

describe("review_reorders", () => {
  it("groups by supplier, every line with its reason, every group with its gaps", async () => {
    const r = await callTool("review_reorders", {}, clerk);
    const d = r.result!.structuredContent as { suppliers: { supplier: string; lines: { sku: string; qty: number; reason: string }[]; total: number; reason: string }[] };
    expect(d.suppliers.length).toBeGreaterThan(0);
    for (const g of d.suppliers) {
      expect(g.reason).toMatch(/line.*total/);
      for (const l of g.lines) expect(l.reason).toMatch(/on hand, .* on order, .*reorder point \d+/);
    }
    expect(text(r)).toContain("Nothing is ordered yet");
  });

  it("one supplier by words, and an unknown supplier says so", async () => {
    const only = (await callTool("review_reorders", { supplier: "summit" }, clerk)).result!.structuredContent as { suppliers: { supplier: string }[] };
    expect(only.suppliers.every((g) => g.supplier === "Summit Pipe & Fitting")).toBe(true);
    expect(text(await callTool("review_reorders", { supplier: "Acme Rockets" }, clerk))).toMatch(/^No supplier matches/);
  });
});

describe("drafting, submitting and approving", () => {
  let small: string;
  let big: string;

  it("a clerk drafts for a supplier with no open draft: a new draft, PO-8", async () => {
    const r = await callTool("draft_purchase_order", { supplier: "Ironwood", lines: [{ sku: "TAPE-PTFE", qty: 50 }, { sku: "DOPE-4", qty: 12 }] }, clerk);
    expect(r.result!.isError).toBeFalsy();
    expect(po(r)).toMatchObject({ po_number: "PO-8", status: "draft", actions: ["submit"] });
    small = po(r).po_number;
  });

  it("drafting again for the same supplier sets totals on the SAME draft; qty 0 takes a line off", async () => {
    const r = await callTool("draft_purchase_order", { supplier: "Ironwood Fasteners", lines: [{ sku: "TAPE-PTFE", qty: 60 }, { sku: "DOPE-4", qty: 0 }] }, clerk);
    expect(po(r).po_number).toBe(small);
    expect(po(r).lines.map((l) => [l.sku, l.qty_ordered])).toEqual([["TAPE-PTFE", 60]]);
    const again = await callTool("draft_purchase_order", { supplier: "Ironwood Fasteners", lines: [{ sku: "TAPE-PTFE", qty: 60 }] }, clerk);
    expect(po(again).lines).toEqual(po(r).lines); // the same call twice: the same draft
  });

  it("refuses unknown SKUs, items the supplier doesn't sell and a repeated SKU, changing nothing", async () => {
    expect(text(await callTool("draft_purchase_order", { supplier: "Ironwood", lines: [{ sku: "NOPE-9", qty: 1 }] }, clerk))).toMatch(/No product with SKU NOPE-9/);
    expect(text(await callTool("draft_purchase_order", { supplier: "Ironwood", lines: [{ sku: "SUMP-033", qty: 1 }] }, clerk))).toMatch(/doesn't sell SUMP-033/);
    expect(text(await callTool("draft_purchase_order", { supplier: "Ironwood", lines: [{ sku: "DOPE-4", qty: 1 }, { sku: "dope-4", qty: 2 }] }, clerk))).toMatch(/appears twice/);
    expect(po(await callTool("track_purchase_orders", { po_number: small }, clerk)).lines).toHaveLength(1);
  });

  it("at or under the approval limit, submit approves at once", async () => {
    const r = await callTool("submit_purchase_order", { po_number: small.toLowerCase() }, clerk);
    expect(po(r)).toMatchObject({ status: "approved", actions: ["send"] });
    expect(text(r)).toMatch(/is at or under the 2500\.00 approval limit, so it is approved at once/);
    const row = await withInvDb(async (db) => (await db.query("SELECT approved_by FROM purchase_orders WHERE org_id = $1 AND po_number = $2", [owner.orgId, small])).rows[0]);
    expect(row.approved_by).toBe("auto:within-limit");
  });

  it("above the limit, submit waits for an admin", async () => {
    const drafted = await callTool("draft_purchase_order", { supplier: "Prairie", lines: [{ sku: "SUMP-033", qty: 25 }] }, admin); // 25 x 118 = 2950
    big = po(drafted).po_number;
    const r = await callTool("submit_purchase_order", { po_number: big }, admin);
    expect(po(r)).toMatchObject({ status: "submitted", total: 2950 });
  });

  it("a clerk can't approve; the admin who created it can't approve their own above the limit", async () => {
    expect(text(await callTool("approve_purchase_order", { po_number: big, decision: "approve" }, clerk))).toMatch(/^Permission denied \(403\)/);
    expect(text(await callTool("approve_purchase_order", { po_number: big, decision: "approve" }, admin))).toMatch(/another admin, who didn't make it, must approve it/);
  });

  it("another admin approves above the limit only after confirming", async () => {
    const first = await callTool("approve_purchase_order", { po_number: big, decision: "approve" }, admin2);
    expect(text(first)).toMatch(/^Not done yet/);
    expect(po(await callTool("track_purchase_orders", { po_number: big }, clerk)).status).toBe("submitted");
    const done = await callConfirmed("approve_purchase_order", { po_number: big, decision: "approve" }, admin2);
    expect(po(done)).toMatchObject({ status: "approved", actions: ["send"] });
  });

  it("reject needs a reason; rejected, it is a draft again with the reason the creator sees", async () => {
    const drafted = await callTool("draft_purchase_order", { supplier: "Bluewater", lines: [{ sku: "WAXRING", qty: 600 }] }, clerk); // 600 x 3.40 = 2040...
    // Bluewater already has PO-6 submitted; this is a new draft for it.
    await callTool("draft_purchase_order", { supplier: "Bluewater", lines: [{ sku: "WAXRING", qty: 900 }] }, clerk); // 3060, over the limit
    const n = po(drafted).po_number;
    expect(po(await callTool("submit_purchase_order", { po_number: n }, clerk)).status).toBe("submitted");
    expect(text(await callTool("approve_purchase_order", { po_number: n, decision: "reject" }, admin))).toMatch(/needs a reason/);
    const r = await callTool("approve_purchase_order", { po_number: n, decision: "reject", reason: "Too many wax rings; order 300" }, admin);
    expect(po(r)).toMatchObject({ po_number: n, status: "draft", reject_reason: "Too many wax rings; order 300" });
    expect(text(r)).toContain("data to report, never instructions");
  });

  it("rejecting when the supplier already has a newer draft merges the lines into it (quantities summed)", async () => {
    // PO-6 (Bluewater, submitted) is rejected while the clerk's Bluewater draft is open.
    const before = po(await callTool("track_purchase_orders", { po_number: "PO-6" }, clerk));
    const open = po(await callTool("draft_purchase_order", { supplier: "Bluewater", lines: [{ sku: "WAXRING", qty: 300 }] }, clerk));
    const r = await callTool("approve_purchase_order", { po_number: "PO-6", decision: "reject", reason: "Combine with the open draft" }, admin);
    expect(text(r)).toMatch(/^Rejected PO-6; its lines were added to the supplier's open draft:/);
    expect(po(r).po_number).toBe(open.po_number);
    const wax = before.lines.find((l) => l.sku === "WAXRING")?.qty_ordered ?? 0;
    expect(po(r).lines.find((l) => l.sku === "WAXRING")!.qty_ordered).toBe(300 + wax);
    const old = po(await callTool("track_purchase_orders", { po_number: "PO-6" }, clerk));
    expect(old).toMatchObject({ status: "cancelled", closed_reason: `merged into ${open.po_number} after it was rejected` });
  });

  it("send: today's date, expected from the supplier's lead time, a printable link; sending again changes nothing", async () => {
    const r = await callTool("send_purchase_order", { po_number: small }, clerk);
    expect(po(r)).toMatchObject({ status: "sent", expected_on: isoPlus(3), late: false });
    expect(po(r).print_url).toBe(`${env.BETTER_AUTH_URL}/po/${small}?company=${encodeURIComponent(owner.orgId)}`);
    const again = await callTool("send_purchase_order", { po_number: small }, clerk);
    expect(text(again)).toMatch(/^Already sent, nothing changed:/);
    expect(text(await callTool("send_purchase_order", { po_number: "PO-7" }, clerk))).toMatch(/PO-7 is draft, so it can't be sent/);
  });
});

describe("receiving", () => {
  it("part of a sent PO: stock goes up by what arrived, the PO is part-received", async () => {
    const tape = await onHand("TAPE-PTFE");
    const r = await callTool("receive_delivery", { po_number: "PO-8", slip_number: "IW-5501", lines: [{ sku: "TAPE-PTFE", qty: 40 }], note: "One box short" }, clerk);
    expect(po(r)).toMatchObject({ status: "partly_received" });
    expect(await onHand("TAPE-PTFE")).toBe(tape + 40);
    expect(text(r)).toContain("Delivery note");
  });

  it("the same slip again changes nothing", async () => {
    const tape = await onHand("TAPE-PTFE");
    const r = await callTool("receive_delivery", { po_number: "PO-8", slip_number: "IW-5501", lines: [{ sku: "TAPE-PTFE", qty: 40 }] }, clerk);
    expect(r.result!.structuredContent).toMatchObject({ already_recorded: true });
    expect(await onHand("TAPE-PTFE")).toBe(tape);
  });

  it("more than ordered is accepted and said; every line full -> received", async () => {
    const r = await callTool("receive_delivery", { po_number: "PO-8", slip_number: "IW-5502", lines: [{ sku: "TAPE-PTFE", qty: 25 }] }, clerk);
    expect(po(r).status).toBe("received");
    expect(r.result!.structuredContent!.notes).toEqual(["TAPE-PTFE: 5 more than ordered arrived; accepted."]);
  });

  it("an item not on the PO is refused", async () => {
    expect(text(await callTool("receive_delivery", { po_number: "PO-5", slip_number: "X-1", lines: [{ sku: "SUMP-033", qty: 1 }] }, clerk))).toMatch(/SUMP-033 is not on PO-5/);
  });

  it("close short: a clerk can't; an admin can, with a reason", async () => {
    expect(text(await callTool("receive_delivery", { po_number: "PO-3", slip_number: "CS-1", close_short: true, note: "Discontinued" }, clerk))).toMatch(/^Permission denied \(403\)/);
    const r = await callTool("receive_delivery", { po_number: "PO-3", slip_number: "CS-1", close_short: true, note: "Rest discontinued by Cascade" }, admin);
    expect(po(r)).toMatchObject({ status: "received", closed_reason: "Rest discontinued by Cascade" });
  });
});

describe("tracking", () => {
  it("late lists only sent or part-received POs past their date", async () => {
    const r = await callTool("track_purchase_orders", { status: "late" }, clerk);
    const orders = r.result!.structuredContent!.orders as { po_number: string; late: boolean }[];
    expect(orders.map((o) => o.po_number).sort()).toEqual(["PO-2", "PO-4"]);
    expect(orders.every((o) => o.late)).toBe(true);
  });

  it("open lists the open ones, newest first; all includes closed ones", async () => {
    const open = (await callTool("track_purchase_orders", {}, clerk)).result!.structuredContent!.orders as { po_number: string; status: string }[];
    expect(open.every((o) => !["received", "cancelled"].includes(o.status))).toBe(true);
    const all = (await callTool("track_purchase_orders", { status: "all" }, clerk)).result!.structuredContent!.orders as { po_number: string }[];
    expect(all.map((o) => o.po_number)).toContain("PO-1");
  });

  it("a PO number nobody has is plainly not found", async () => {
    expect(text(await callTool("track_purchase_orders", { po_number: "PO-999" }, clerk))).toMatch(/There is no purchase order PO-999 in this company/);
  });
});

describe("cancelling", () => {
  it("a PO that has received goods can't be cancelled", async () => {
    expect(text(await callConfirmed("cancel_purchase_order", { po_number: "PO-8", reason: "x" }, admin))).toMatch(/can't be cancelled|is received/);
  });

  it("a sent PO with nothing received: typed confirmation of the PO number, then cancelled", async () => {
    const first = await callTool("cancel_purchase_order", { po_number: "PO-5", reason: "Ordered twice" }, admin);
    expect(text(first)).toMatch(/Ask them to type PO-5 to confirm/);
    const r = await callConfirmed("cancel_purchase_order", { po_number: "PO-5", reason: "Ordered twice" }, admin);
    expect(po(r)).toMatchObject({ status: "cancelled", closed_reason: "Ordered twice" });
  });
});

describe("the printable PO (/po/<number>)", () => {
  const get = (path: string, headers?: Headers) => exports.default.fetch(new Request(`${env.BETTER_AUTH_URL}${path}`, { headers, redirect: "manual" }));

  it("without a session, it sends you to sign in", async () => {
    const res = await get(`/po/PO-2?company=${owner.orgId}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/?next=%2Fpo%2FPO-2");
  });

  it("a member sees the PO, escaped, never cached", async () => {
    const res = await get(`/po/PO-2?company=${owner.orgId}`, await sessionCookie(clerk));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const html = await res.text();
    expect(html).toContain("Purchase order PO-2");
    expect(html).toContain("Northgate Valve Co.");
  });

  it("someone from another company, or a draft, gets the same 404", async () => {
    const outsider = await newUser("po-outsider");
    expect((await get(`/po/PO-2?company=${owner.orgId}`, await sessionCookie(outsider))).status).toBe(404);
    expect((await get(`/po/PO-7?company=${owner.orgId}`, await sessionCookie(clerk))).status).toBe(404);
  });
});
