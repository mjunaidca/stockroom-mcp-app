// Step 11: the clean-up alarm in UserState. runDurableObjectAlarm runs the
// object's scheduled alarm now, as Cloudflare would when its time came.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, refillWrites } from "./helpers";
import { seedCompany } from "./sales-db";
import { newUser, type TestUser } from "./users";
import { DRAFT_TTL_MS, userState, type Bucket, type Draft } from "../src/sales/user-state";

const DAY = DRAFT_TTL_MS;
const storageOf = (who: TestUser) =>
  runInDurableObject(userState(who), async (_i, state) => ({ keys: [...(await state.storage.list()).keys()], alarm: await state.storage.getAlarm() }));
// Move the draft's last change into the past, as if the rep walked away.
const ageDraft = (who: TestUser, ms: number) =>
  runInDurableObject(userState(who), async (_i, state) => {
    const d = (await state.storage.get<Draft>("draft"))!;
    await state.storage.put("draft", { ...d, updatedAt: d.updatedAt - ms });
  });
const ageBucket = (who: TestUser, ms: number) =>
  runInDurableObject(userState(who), async (_i, state) => {
    const b = (await state.storage.get<Bucket>("writes"))!;
    await state.storage.put("writes", { ...b, at: b.at - ms });
  });

let rep: TestUser;
beforeAll(async () => {
  rep = await newUser("cleanup-rep");
  await seedCompany(rep.orgId);
});

describe("the clean-up alarm", () => {
  it("is set 24 hours after each change to the draft", async () => {
    await refillWrites(rep);
    const before = Date.now();
    await callTool("add_to_order_draft", { items: [{ sku: "OIL-CAN-5", quantity: 1 }] }, rep);
    const { alarm } = await storageOf(rep);
    expect(alarm).toBeGreaterThanOrEqual(before + DAY);
    expect(alarm).toBeLessThanOrEqual(Date.now() + DAY);
  });

  it("keeps a draft touched less than 24 hours ago, and moves the alarm to its 24 hours", async () => {
    await ageDraft(rep, DAY - 60_000);
    expect(await runDurableObjectAlarm(userState(rep))).toBe(true);
    const lines = (await callTool("view_order_draft", {}, rep)).result!.structuredContent?.lines as unknown[];
    expect(lines).toHaveLength(1);
    expect((await storageOf(rep)).alarm).toBeGreaterThan(Date.now());
  });

  it("throws away a draft untouched for 24 hours, and the empty object stops existing", async () => {
    await ageDraft(rep, DAY);
    await ageBucket(rep, DAY);
    expect(await runDurableObjectAlarm(userState(rep))).toBe(true);
    expect(await storageOf(rep)).toEqual({ keys: [], alarm: null });
    expect((await callTool("view_order_draft", {}, rep)).result!.structuredContent?.lines).toEqual([]);
  });

  it("keeps a write bucket that is still refilling, so the limit stays exact", async () => {
    const writer = await newUser("cleanup-writer");
    await userState(writer).spendWriteToken();
    // No draft, so only the bucket keeps the object; a stale draft is not the case here.
    expect(await runDurableObjectAlarm(userState(writer))).toBe(true);
    expect((await storageOf(writer)).keys).toEqual(["writes"]);
    // A minute later it is full again, so the next alarm empties the object.
    await ageBucket(writer, 60_000);
    expect(await runDurableObjectAlarm(userState(writer))).toBe(true);
    expect(await storageOf(writer)).toEqual({ keys: [], alarm: null });
  });

  it("gives someone who only writes (never drafts) an alarm too, so nothing is left behind", async () => {
    const writer = await newUser("cleanup-writer-two");
    await userState(writer).spendWriteToken();
    expect((await storageOf(writer)).alarm).not.toBeNull();
  });

  it("throws away a stale draft but keeps a bucket in use", async () => {
    const both = await newUser("cleanup-both");
    await seedCompany(both.orgId);
    await callTool("add_to_order_draft", { items: [{ sku: "OIL-CAN-5", quantity: 1 }] }, both);
    await ageDraft(both, DAY);
    expect(await runDurableObjectAlarm(userState(both))).toBe(true);
    expect((await storageOf(both)).keys).toEqual(["writes"]);
  });
});
