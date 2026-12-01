// Step 11: the draft order, built over several calls and kept in the
// user's UserState Durable Object, then submitted to Neon as one order.
import { runInDurableObject } from "cloudflare:test";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { callConfirmed, callTool, refillWrites } from "./helpers";
import { seedCompany, withTestDb } from "./sales-db";
import { newUser, type TestUser } from "./users";
import { applyChange, userState, type Draft } from "../src/sales/user-state";

let rep: TestUser;
let other: TestUser;
type Line = { sku: string; quantity: number; unit_price?: number | null };

const call = async (tool: string, args: Record<string, unknown> = {}, as = rep) => (await callTool(tool, args, as)).result!;
const orderCount = (orgId: string) =>
  withTestDb(async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId])).rows[0]!.n);

beforeAll(async () => {
  rep = await newUser("draft-rep");
  other = await newUser("draft-other");
  await seedCompany(rep.orgId);
  await seedCompany(other.orgId);
});

describe("the draft rule (applyChange)", () => {
  const start = applyChange(null, { lines: [{ sku: "A", name: "a", quantity: 2, mode: "add" }] }, 1);
  const draft = (start.ok ? start.draft : null)!;

  it("adds to a line, sets a line, and removes it at 0", () => {
    const added = applyChange(draft, { lines: [{ sku: "A", name: "a", quantity: 3, mode: "add" }] }, 2);
    expect(added.ok && added.draft.lines).toEqual([{ sku: "A", name: "a", quantity: 5 }]);
    const set = applyChange(draft, { lines: [{ sku: "A", name: "a", quantity: 7, mode: "set" }] }, 2);
    expect(set.ok && set.draft.lines[0]!.quantity).toBe(7);
    const removed = applyChange(draft, { lines: [{ sku: "A", name: "a", quantity: 0, mode: "set" }] }, 2);
    expect(removed.ok && removed.draft.lines).toEqual([]);
  });

  it("counts the version up on every change", () => {
    expect(draft.version).toBe(1);
    const next = applyChange(draft, { lines: [{ sku: "B", name: "b", quantity: 1, mode: "add" }] }, 2);
    expect(next.ok && next.draft.version).toBe(2);
  });

  it("refuses a 26th line and a line over 100,000 units, changing nothing", () => {
    const many = Array.from({ length: 26 }, (_, i) => ({ sku: `S${i}`, name: "x", quantity: 1, mode: "add" as const }));
    expect(applyChange(null, { lines: many }, 1).ok).toBe(false);
    expect(applyChange(draft, { lines: [{ sku: "A", name: "a", quantity: 100_000, mode: "add" }] }, 2).ok).toBe(false);
  });
});

describe("draft tools", () => {
  beforeEach(() => refillWrites(rep, other));
  it("builds a draft over several calls, and keeps it between them", async () => {
    expect((await call("view_order_draft")).structuredContent?.lines).toEqual([]);

    const first = await call("add_to_order_draft", { customer: "orders@alnoor-mart.pk", items: [{ sku: "oil-can-5", quantity: 10 }] });
    expect(first.isError).toBeFalsy();
    // A separate call, as the next chat message would be: the draft is still there.
    const second = await call("add_to_order_draft", { items: [{ sku: "TEA-GRN-25", quantity: 4 }, { sku: "OIL-CAN-5", quantity: 2 }] });
    expect(second.isError).toBeFalsy();

    const view = await call("view_order_draft");
    const lines = view.structuredContent?.lines as Line[];
    expect(view.structuredContent?.customer).toMatchObject({ email: "orders@alnoor-mart.pk", name: "Al-Noor Mart" });
    expect(lines.map((l) => [l.sku, l.quantity])).toEqual([
      ["OIL-CAN-5", 12],
      ["TEA-GRN-25", 4],
    ]);
    // Priced now, from the catalog, not stored in the draft.
    for (const l of lines) expect(l.unit_price).toEqual(expect.any(Number));
    expect(view.structuredContent?.total).toBeGreaterThan(0);
  });

  it("changes and removes a line with mode set", async () => {
    await call("add_to_order_draft", { items: [{ sku: "OIL-CAN-5", quantity: 5 }], mode: "set" });
    await call("add_to_order_draft", { items: [{ sku: "TEA-GRN-25", quantity: 0 }], mode: "set" });
    const lines = (await call("view_order_draft")).structuredContent?.lines as Line[];
    expect(lines.map((l) => [l.sku, l.quantity])).toEqual([["OIL-CAN-5", 5]]);
  });

  it("refuses unknown products and customers, and changes nothing", async () => {
    const before = (await call("view_order_draft")).structuredContent;
    const badSku = await call("add_to_order_draft", { items: [{ sku: "NO-SUCH-1", quantity: 1 }, { sku: "SAF-10", quantity: 1 }] });
    expect(badSku.isError).toBe(true);
    expect(JSON.stringify(badSku.content)).toContain("NO-SUCH-1");
    const badCustomer = await call("add_to_order_draft", { customer: "nobody-at-all@example.com" });
    expect(badCustomer.isError).toBe(true);
    expect((await call("view_order_draft")).structuredContent).toEqual(before);
  });

  it("asks which customer when a name matches several", async () => {
    // "a" is in nearly every customer's name.
    const reply = await call("add_to_order_draft", { customer: "ar" });
    expect(reply.isError).toBe(true);
    expect(JSON.stringify(reply.content)).toMatch(/Several customers match/);
  });

  it("refuses an empty call and a 0 with mode add", async () => {
    // The schema refuses it, as a tool error or a protocol error depending on the SDK.
    const empty = await callTool("add_to_order_draft", {}, rep);
    expect(empty.result?.isError ?? Boolean(empty.error)).toBe(true);
    expect((await call("add_to_order_draft", { items: [{ sku: "OIL-CAN-5", quantity: 0 }] })).isError).toBe(true);
  });

  it("submits the draft as one order in Neon, then clears it", async () => {
    const before = await orderCount(rep.orgId);
    const reply = await call("submit_order_draft");
    expect(reply.isError).toBeFalsy();
    expect(reply.structuredContent).toMatchObject({ customer: "Al-Noor Mart", duplicate: false, draft_cleared: true });
    expect(reply.structuredContent?.order_number).toMatch(/^SO-\d+$/);
    expect(await orderCount(rep.orgId)).toBe(before + 1);
    expect((await call("view_order_draft")).structuredContent?.lines).toEqual([]);
  });

  it("refuses to submit an empty or customer-less draft, recording nothing", async () => {
    const before = await orderCount(rep.orgId);
    expect((await call("submit_order_draft")).isError).toBe(true);
    await call("add_to_order_draft", { items: [{ sku: "SAF-10", quantity: 1 }] });
    const noCustomer = await call("submit_order_draft");
    expect(noCustomer.isError).toBe(true);
    expect(JSON.stringify(noCustomer.content)).toContain("no customer");
    expect(await orderCount(rep.orgId)).toBe(before);
    // The draft is kept for the user to finish.
    expect((await call("view_order_draft")).structuredContent?.lines).toHaveLength(1);
  });

  it("keeps the draft when Neon refuses the order (a product removed since)", async () => {
    await call("add_to_order_draft", { customer: "orders@alnoor-mart.pk" });
    // Plant a line the catalog doesn't have, as if the product were removed after it was added.
    await runInDurableObject(userState(rep), async (_i, state) => {
      const d = (await state.storage.get<Draft>("draft"))!;
      await state.storage.put("draft", { ...d, lines: [...d.lines, { sku: "GONE-1", name: "Discontinued", quantity: 1 }] });
    });
    const before = await orderCount(rep.orgId);
    const reply = await call("submit_order_draft");
    expect(reply.isError).toBe(true);
    expect(JSON.stringify(reply.content)).toContain("GONE-1");
    expect(await orderCount(rep.orgId)).toBe(before);
    expect(((await call("view_order_draft")).structuredContent?.lines as Line[]).map((l) => l.sku)).toContain("GONE-1");
  });

  it("does not throw away a draft that changed while it was being submitted", async () => {
    // clearDraft(version) is what submit_order_draft calls after Neon says saved.
    const stub = userState(rep);
    const draft = (await stub.getDraft())!;
    await stub.changeDraft({ lines: [{ sku: "SAF-10", name: "x", quantity: 1, mode: "add" }] });
    expect((await stub.clearDraft(draft.version)).cleared).toBe(false);
    expect((await stub.clearDraft()).cleared).toBe(true);
  });

  it("clear_order_draft discards the draft and records nothing", async () => {
    await call("add_to_order_draft", { customer: "orders@alnoor-mart.pk", items: [{ sku: "OIL-CAN-5", quantity: 1 }] });
    const before = await orderCount(rep.orgId);
    expect((await callConfirmed("clear_order_draft", {}, rep)).result!.structuredContent).toEqual({ cleared: true });
    expect((await callConfirmed("clear_order_draft", {}, rep)).result!.structuredContent).toEqual({ cleared: false });
    expect(await orderCount(rep.orgId)).toBe(before);
  });

  it("never shows one person's draft to another", async () => {
    await call("add_to_order_draft", { customer: "orders@alnoor-mart.pk", items: [{ sku: "OIL-CAN-5", quantity: 3 }] });
    expect((await call("view_order_draft", {}, other)).structuredContent?.lines).toEqual([]);
    expect((await call("submit_order_draft", {}, other)).isError).toBe(true);
    await callConfirmed("clear_order_draft", {}, rep);
  });
});
