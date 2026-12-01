// Step 11: the per-user write limit (token bucket in UserState).
import { runInDurableObject } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, rpc } from "./helpers";
import { seedCompany, withTestDb } from "./sales-db";
import { newUser, type TestUser } from "./users";
import { spendToken, userState, WRITE_BURST, WRITE_REFILL_MS, type Bucket } from "../src/sales/user-state";

const orderCount = (orgId: string) =>
  withTestDb(async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId])).rows[0]!.n);

// Empty a person's bucket, as if they had just made 10 changes.
const drain = (user: TestUser) =>
  runInDurableObject(userState(user), (_i, state) => state.storage.put("writes", { tokens: 0, at: Date.now() } satisfies Bucket));

describe("the bucket rule (spendToken)", () => {
  it("lets a burst of 10 through, then says to wait 6 seconds", () => {
    let bucket: Bucket | null = null;
    for (let i = 0; i < WRITE_BURST; i++) {
      const r = spendToken(bucket, 1_000);
      expect(r.check.ok).toBe(true);
      bucket = r.bucket;
    }
    const refused = spendToken(bucket, 1_000);
    expect(refused.check).toEqual({ ok: false, retryAfterSeconds: 6 });
    // The wait it names is true: one token is back 6 seconds later.
    expect(spendToken(refused.bucket, 1_000 + WRITE_REFILL_MS).check.ok).toBe(true);
  });

  it("never lets more than 20 writes through in any 60 seconds, however hard a script tries", () => {
    // A script calling every 100 ms for 5 minutes.
    let bucket: Bucket | null = null;
    const passed: number[] = [];
    for (let t = 0; t < 300_000; t += 100) {
      const r = spendToken(bucket, t);
      bucket = r.bucket;
      if (r.check.ok) passed.push(t);
    }
    for (const start of passed) expect(passed.filter((t) => t >= start && t < start + 60_000).length).toBeLessThanOrEqual(20);
    // ...and it still gets its fair share: about 10 a minute after the burst.
    expect(passed.length).toBeGreaterThanOrEqual(55);
  });

  it("refills to 10 at most, never more, after a long quiet spell", () => {
    const r = spendToken({ tokens: 3, at: 0 }, 24 * 3_600_000);
    expect(r.check).toEqual({ ok: true, remaining: WRITE_BURST - 1 });
  });
});

describe("the limit on real tool calls", () => {
  let rep: TestUser;
  let colleague: TestUser;

  beforeAll(async () => {
    rep = await newUser("limit-rep");
    colleague = await newUser("limit-colleague");
    await seedCompany(rep.orgId);
    await seedCompany(colleague.orgId);
  });

  // Review fix (step 20): this test used to make 10 real calls and expect the
  // 11th to be refused. Under a full, busy test run those 10 calls sometimes
  // took over 6 seconds, a token refilled, and the 11th passed: the test
  // depended on the machine's speed. Now it starts from a bucket with
  // exactly ONE token whose refill clock starts in the future, so the second
  // call is refused however slow the run is. (The burst of 10 itself is
  // proven by the pure spendToken tests above, with fixed clocks.)
  it("refuses the next quick change with a wait the model can act on, and changes nothing", async () => {
    await runInDurableObject(userState(rep), (_i, state) => state.storage.put("writes", { tokens: 1, at: Date.now() + 120_000 } satisfies Bucket));
    const ok = (await callTool("add_to_order_draft", { items: [{ sku: "OIL-CAN-5", quantity: 1 }] }, rep)).result!;
    expect(ok.isError).toBeFalsy();
    const refused = (await callTool("add_to_order_draft", { items: [{ sku: "OIL-CAN-5", quantity: 1 }] }, rep)).result!;
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toMatch(/Rate limit reached \(429\).*Nothing was changed.*Wait [1-6] seconds?/);
    const lines = (await callTool("view_order_draft", {}, rep)).result!.structuredContent?.lines as { quantity: number }[];
    expect(lines[0]!.quantity).toBe(1);
  });

  it("does not limit read-only tools", async () => {
    await drain(rep);
    expect((await callTool("view_order_draft", {}, rep)).result!.isError).toBeFalsy();
    expect((await callTool("list_orders", {}, rep)).result!.isError).toBeFalsy();
  });

  it("is per person: one rep's script doesn't block anyone else", async () => {
    await drain(rep);
    expect((await callTool("add_to_order_draft", { items: [{ sku: "OIL-CAN-5", quantity: 1 }] }, colleague)).result!.isError).toBeFalsy();
  });

  it("lets exactly 10 of 15 simultaneous calls through (no race)", async () => {
    const fresh = await newUser("limit-race");
    const stub = userState(fresh);
    const checks = await Promise.all(Array.from({ length: 15 }, () => stub.spendWriteToken()));
    expect(checks.filter((c) => c.ok)).toHaveLength(WRITE_BURST);
  });
});

describe("every write tool is limited (guard)", () => {
  // Valid input for each write tool, so the call reaches the limit check.
  // A NEW write tool fails the first test below until it is added here,
  // which is the point: nobody can add a write tool that skips the limit.
  const sample: Record<string, Record<string, unknown>> = {
    create_order: { customer_email: "orders@alnoor-mart.pk", items: [{ sku: "OIL-CAN-5", quantity: 1 }] },
    submit_order_draft: {},
    add_to_order_draft: { items: [{ sku: "OIL-CAN-5", quantity: 1 }] },
    clear_order_draft: {},
    invite_member: { email: "someone@example.com" },
    remove_member: { email: "someone@example.com" },
    update_company_settings: { currency: "PKR" },
    update_company_playbook: { monthly_revenue_target: null },
    add_policy_document: { document_id: "limit-test", title: "Limit test", content: "A short policy used only by a test." },
    remove_policy_document: { document_id: "limit-test" },
    // Step 12.
    // Step 13.
    start_sales_report: {},
    approve_report: { run_id: "rpt-limit-test" },
    bulk_import_orders: { csv: "order_ref,order_date,customer_email,sku,quantity,unit_price\nINV-1,2024-03-02,orders@alnoor-mart.pk,OIL-CAN-5,1,2450" },
  };
  let admin: TestUser;

  beforeAll(async () => {
    admin = await newUser("limit-guard");
    await seedCompany(admin.orgId);
  });

  it("the sample list covers exactly the tools not marked read-only", async () => {
    const tools = (await rpc<{ tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] }>("tools/list", {}, admin)).result!.tools;
    const writes = tools.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name);
    expect(Object.keys(sample).sort()).toEqual(writes.sort());
  });

  it("refuses every write tool once the bucket is empty, and nothing reaches Neon", async () => {
    const before = await orderCount(admin.orgId);
    for (const [tool, args] of Object.entries(sample)) {
      // Drained right before EACH call (review fix, step 20): drained once,
      // a slow run of 13 calls lasted over 6 seconds, a token refilled and
      // one tool got through.
      await drain(admin);
      const reply = await callTool(tool, args, admin);
      expect(reply.error, `${tool}: ${JSON.stringify(reply.error)}`).toBeUndefined();
      expect(JSON.stringify(reply.result!.content), tool).toContain("Rate limit reached (429)");
    }
    expect(await orderCount(admin.orgId)).toBe(before);
  });
});
