// Step 21, review round 3: five findings in purchasing, stock and imports,
// each reproduced here first (these tests failed before the fixes), then
// fixed in the rules and tools.
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { callConfirmed, callTool } from "../helpers";
import { joinCompany, newUser, type TestUser } from "../users";
import { consumeImportBatch } from "../../src/inventory/imports/consumer";
import type { ImportMessage } from "../../src/inventory/imports/start";
import { seedDemo, withInvDb } from "./db";

type Reply = Awaited<ReturnType<typeof callTool>>;
const text = (r: Reply) => r.result!.content[0]!.text;
const po = (r: Reply) => r.result!.structuredContent!.po as { po_number: string; status: string; total: number };

let owner: TestUser; // the owner
let admin: TestUser; // an admin
let clerk: TestUser; // a member

let sent: ImportMessage[] = [];
beforeEach(() => {
  sent = [];
  vi.spyOn(env.IMPORTS, "sendBatch").mockImplementation(async (messages) => {
    for (const m of messages as Iterable<MessageSendRequest<ImportMessage>>) sent.push(m.body);
    return undefined as never;
  });
});
afterEach(() => vi.restoreAllMocks());

beforeAll(async () => {
  owner = await newUser("round-owner");
  admin = await joinCompany(await newUser("round-admin"), owner.orgId, "admin");
  clerk = await joinCompany(await newUser("round-clerk"), owner.orgId, "member");
  await seedDemo(owner.orgId, "ridgeline");
});

describe("1. nobody who made a PO approves it, not only its creator", () => {
  it("an admin who added $4,720 of lines to a clerk's draft can't approve it after the clerk submits it", async () => {
    const draft = po(await callTool("draft_purchase_order", { supplier: "Prairie", lines: [{ sku: "SUMP-033", qty: 1 }] }, clerk));
    await callTool("draft_purchase_order", { supplier: "Prairie", lines: [{ sku: "SUMP-033", qty: 40 }] }, admin);
    expect(po(await callTool("submit_purchase_order", { po_number: draft.po_number }, clerk)).status).toBe("submitted");
    const r = await callTool("approve_purchase_order", { po_number: draft.po_number, decision: "approve" }, admin);
    expect(text(r)).toMatch(/You added lines to PO-\d+.*another admin, who didn't make it, must approve it/);
    // The owner, who didn't touch it, can (after confirming).
    expect(po(await callConfirmed("approve_purchase_order", { po_number: draft.po_number, decision: "approve" }, owner)).status).toBe("approved");
  });

  it("an admin who submitted a colleague's draft can't approve it either", async () => {
    const draft = po(await callTool("draft_purchase_order", { supplier: "Prairie", lines: [{ sku: "SUMP-033", qty: 30 }] }, clerk));
    await callTool("submit_purchase_order", { po_number: draft.po_number }, admin);
    expect(text(await callTool("approve_purchase_order", { po_number: draft.po_number, decision: "approve" }, admin))).toMatch(/You submitted PO-\d+/);
  });
});

describe("2. splitting an order doesn't get around the approval limit", () => {
  it("ten $2,088 orders to one supplier: only the first is approved without a manager; the rest wait, naming the earlier ones", async () => {
    // Two clerks take turns, so the 20-writes-a-minute limit per person
    // doesn't get in the way of the test.
    const clerks = [await joinCompany(await newUser("round-split-a"), owner.orgId, "member"), await joinCompany(await newUser("round-split-b"), owner.orgId, "member")];
    const statuses: string[] = [];
    let lastReason = "";
    for (let i = 0; i < 10; i++) {
      const clerk = clerks[i % 2]!;
      const draft = po(await callTool("draft_purchase_order", { supplier: "Ironwood", lines: [{ sku: "PVC-CEM-8", qty: 290 }] }, clerk));
      expect(draft.total).toBe(2088);
      const submitted = await callTool("submit_purchase_order", { po_number: draft.po_number }, clerk);
      statuses.push(po(submitted).status);
      lastReason = text(submitted);
    }
    expect(statuses[0]).toBe("approved");
    expect(statuses.slice(1).every((s) => s === "submitted")).toBe(true);
    expect(lastReason).toMatch(/approved without a manager in the last 7 days \(PO-\d+: 2088\.00\) it comes to 4176\.00, over the 2500\.00 approval limit/);
  });
});

describe("3. an approval confirmation is sealed to the order it showed", () => {
  it("rejected, raised and resubmitted inside the 5 minutes: the old yes doesn't approve the bigger order", async () => {
    const clerk = await joinCompany(await newUser("round-raise"), owner.orgId, "member");
    const draft = po(await callTool("draft_purchase_order", { supplier: "Northgate", lines: [{ sku: "BFP-075", qty: 20 }] }, clerk));
    await callTool("submit_purchase_order", { po_number: draft.po_number }, clerk);
    const asked = await callTool("approve_purchase_order", { po_number: draft.po_number, decision: "approve" }, owner);
    const code = /confirmation_code: "([^"]+)"/.exec(text(asked))?.[1];
    expect(code, text(asked)).toBeDefined();
    await callTool("approve_purchase_order", { po_number: draft.po_number, decision: "reject", reason: "Too few, order more" }, owner);
    await callTool("draft_purchase_order", { supplier: "Northgate", lines: [{ sku: "BFP-075", qty: 200 }] }, clerk);
    await callTool("submit_purchase_order", { po_number: draft.po_number }, clerk);
    const oldYes = await callTool("approve_purchase_order", { po_number: draft.po_number, decision: "approve", confirmation_code: code }, owner);
    expect(text(oldYes)).toMatch(/for a different action or different details\. Nothing was changed/);
    expect((await withInvDb(async (db) => (await db.query("SELECT status FROM purchase_orders WHERE org_id = $1 AND po_number = $2", [owner.orgId, draft.po_number])).rows[0]!.status))).toBe("submitted");
  });
});

describe("4. staff limits count one person's changes to one product over 24 hours", () => {
  it("a clerk can't write a shelf off in small slices", async () => {
    const clerk = await joinCompany(await newUser("round-slices"), owner.orgId, "member");
    // Put 20 on the shelf, so the size limit is max(20% of 20, 5) = 5 units.
    await callConfirmed("adjust_stock", { sku: "GV-100", kind: "counted", qty: 20 }, owner);
    expect(text(await callTool("adjust_stock", { sku: "GV-100", kind: "adjusted", qty: -3, reason: "damaged" }, clerk))).toMatch(/^Recorded -3/);
    expect(text(await callTool("adjust_stock", { sku: "GV-100", kind: "adjusted", qty: -2, reason: "damaged" }, clerk))).toMatch(/^Recorded -2/);
    const third = await callTool("adjust_stock", { sku: "GV-100", kind: "adjusted", qty: -1, reason: "lost" }, clerk);
    expect(text(third)).toMatch(/with your other changes to it in the last 24 hours: 5 units.*Ask an admin/);
    // Another clerk's own changes are their own: the limit is per person.
  });
});

describe("5. imports and late orders", () => {
  const onHand = (sku: string) => withInvDb(async (db) => (await db.query("SELECT on_hand FROM stock_levels l JOIN products p USING (org_id, product_id) WHERE p.org_id = $1 AND p.sku = $2", [owner.orgId, sku])).rows[0]!.on_hand as number);

  it("a till line exported twice in one file is one sale, reported as a repeat", async () => {
    const before = await onHand("HB-050");
    const r = await callTool("import_inventory_file", { kind: "sales", csv: "date,sku,qty,reference\n2026-12-01,HB-050,2,T-900\n2026-12-01,HB-050,2,T-900" }, owner);
    expect(text(r)).toMatch(/1 repeated till line\(s\) counted once/);
    for (const m of sent) await consumeImportBatch(m);
    expect(await onHand("HB-050")).toBe(before - 2);
  });

  it("with the till's line column, two lines of one receipt are both sold, and a re-exported line counts once", async () => {
    const before = await onHand("TPV-075");
    const csv = "date,sku,qty,reference,line\n2026-12-01,TPV-075,1,T-901,1\n2026-12-01,TPV-075,1,T-901,2\n2026-12-01,TPV-075,1,T-901,2";
    const r = await callTool("import_inventory_file", { kind: "sales", csv }, owner);
    expect(text(r)).toMatch(/1 repeated till line\(s\) counted once/);
    expect(text(r)).not.toMatch(/Ignored columns/);
    for (const m of sent) await consumeImportBatch(m);
    expect(await onHand("TPV-075")).toBe(before - 2);
  });

  it("status=late finds the oldest late PO even behind 200 newer ones, oldest due first", async () => {
    const company = await newUser("round-late");
    await seedDemo(company.orgId, "ridgeline");
    const late = await callTool("track_purchase_orders", { status: "late" }, company);
    const lateBefore = (late.result!.structuredContent!.orders as { po_number: string }[]).map((o) => o.po_number);
    expect(lateBefore.length).toBeGreaterThan(0);
    // 205 newer approved orders, none late.
    await withInvDb((db) =>
      db.query(
        `INSERT INTO purchase_orders (org_id, supplier_id, status, created_by, approved_by, approved_at)
         SELECT $1, (SELECT min(supplier_id) FROM suppliers WHERE org_id = $1), 'approved', 'seed', 'seed', now() FROM generate_series(1, 205)`,
        [company.orgId],
      ),
    );
    const after = await callTool("track_purchase_orders", { status: "late" }, company);
    const orders = after.result!.structuredContent!.orders as { po_number: string; expected_on: string }[];
    expect(orders.map((o) => o.po_number).sort()).toEqual([...lateBefore].sort());
    expect(orders.map((o) => o.expected_on)).toEqual([...orders.map((o) => o.expected_on)].sort());
  });
});

describe("6. products found by the words people use (found on production)", () => {
  it("check_stock finds the half inch PEX elbow from words, plurals and filler, and only that one", async () => {
    for (const query of ["half inch pex elbow", "How many half inch PEX elbows", "three quarter inch pex elbows"]) {
      const r = await callTool("check_stock", { query }, clerk);
      const skus = (r.result!.structuredContent!.items as { sku: string }[]).map((i) => i.sku);
      expect(skus, query).toEqual([query.startsWith("three") ? "PEX-ELB-075" : "PEX-ELB-050"]);
    }
  });
});
