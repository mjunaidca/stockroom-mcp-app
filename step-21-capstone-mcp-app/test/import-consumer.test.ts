// Step 12: the queue consumer (the "cook"). Envelopes are made by the real
// bulk_import_orders tool (sendBatch is caught), then handed to the
// consumer as Cloudflare would hand them to queue(). What must hold:
// - good orders are saved whole, with the file's prices and source_ref;
// - unknown customers or SKUs fail only their order, with a reason;
// - the same envelope delivered twice, or the same file imported twice,
//   never creates a second order;
// - a person removed or demoted mid-import: the remaining envelopes are
//   refused and nothing more is written;
// - an envelope can't write into another company;
// - a database failure retries the envelope, waiting longer each time;
// - the dead-letter consumer finishes the import without writing orders.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callTool, refillWrites } from "./helpers";
import { seedCompany, setTier, withTestDb } from "./sales-db";
import { joinCompany, newUser, type TestUser } from "./users";
import type { ImportMessage } from "../src/sales/imports";
// The same function the Worker's queue() entry point calls (src/index.ts).
import { consumeImports } from "../src/sales/import-consumer";

const HEADER = "order_ref,order_date,customer_email,sku,quantity,unit_price";
const GOOD = [
  "INV-2291,2024-03-02,admin@gulberggrocery.pk,ATTA-10,10,2450",
  "INV-2291,2024-03-02,admin@gulberggrocery.pk,DET-2KG,4,890.50",
  "INV-2292,2024-03-03,buying@capitalstores.pk,DISH-LIQ-1,2,1200",
];
const BAD = [
  "INV-2300,2024-03-04,nobody@unknown.pk,ATTA-10,1,100",
  "INV-2301,2024-03-04,buying@capitalstores.pk,OIL-CAN-50,1,100",
];
const CSV = [HEADER, ...GOOD, ...BAD].join("\n");

let sent: ImportMessage[] = [];

// A batch as Cloudflare hands it to queue(), with ack and retry recorded.
function batchOf(messages: ImportMessage[], queue = "stockroom-inventory-imports", attempts = 1) {
  const calls: { ack: number; retry: { delaySeconds?: number }[] } = { ack: 0, retry: [] };
  const batch = {
    queue,
    messages: messages.map((body, i) => ({
      id: `m${i}`,
      timestamp: new Date(),
      body,
      attempts,
      ack: () => void calls.ack++,
      retry: (options?: { delaySeconds?: number }) => void calls.retry.push(options ?? {}),
    })),
    ackAll: () => {},
    retryAll: () => {},
  } as unknown as MessageBatch<ImportMessage>;
  return { batch, calls };
}

async function deliver(messages: ImportMessage[], queue?: string, attempts?: number) {
  const { batch, calls } = batchOf(messages, queue, attempts);
  await consumeImports(batch);
  return calls;
}

async function startImport(user: TestUser, csv = CSV): Promise<{ importId: number; messages: ImportMessage[] }> {
  sent = [];
  const reply = await callTool("bulk_import_orders", { csv }, user);
  if (reply.result?.isError) throw new Error(JSON.stringify(reply.result.content));
  return { importId: (reply.result!.structuredContent as { import_id: number }).import_id, messages: [...sent] };
}

const ordersFromImports = (orgId: string) =>
  withTestDb(async (db) =>
    (
      await db.query<{ source_ref: string; lines: string }>(
        `SELECT o.source_ref, string_agg(p.sku || ' x' || i.quantity || ' @' || i.unit_price, ', ' ORDER BY p.sku) AS lines
           FROM orders o JOIN order_items i USING (org_id, order_id) JOIN products p USING (org_id, product_id)
          WHERE o.org_id = $1 AND o.source_ref IS NOT NULL GROUP BY o.source_ref ORDER BY o.source_ref`,
        [orgId],
      )
    ).rows,
  );
const outcomesOf = (orgId: string, importId: number) =>
  withTestDb(async (db) =>
    Object.fromEntries(
      (await db.query<{ order_ref: string; outcome: string }>("SELECT order_ref, outcome FROM import_outcomes WHERE org_id = $1 AND import_id = $2", [orgId, importId])).rows.map((r) => [
        r.order_ref,
        r.outcome,
      ]),
    ),
  );
const stoppedReason = (orgId: string, importId: number) =>
  withTestDb(async (db) => (await db.query<{ r: string | null }>("SELECT stopped_reason AS r FROM imports WHERE org_id = $1 AND import_id = $2", [orgId, importId])).rows[0]?.r);
const setRole = (user: TestUser, role: string) =>
  env.DB.prepare(`UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?`).bind(role, user.userId, user.orgId).run();

beforeEach(() => {
  vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async (messages) => {
    for (const m of messages) sent.push(m.body as ImportMessage);
    return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } } as QueueSendBatchResponse;
  });
});
afterEach(() => vi.restoreAllMocks());

async function freshAdmin(name: string) {
  const admin = await newUser(name);
  await seedCompany(admin.orgId);
  await refillWrites(admin);
  return admin;
}

describe("the consumer saves an import", () => {
  it("saves good orders whole with the file's prices, fails unknown customers and SKUs, and acks", async () => {
    const admin = await freshAdmin("consume-ok");
    const { importId, messages } = await startImport(admin);
    const calls = await deliver(messages);
    expect(calls).toEqual({ ack: messages.length, retry: [] });

    expect(await ordersFromImports(admin.orgId)).toEqual([
      { source_ref: "INV-2291", lines: "ATTA-10 x10 @2450.00, DET-2KG x4 @890.50" },
      { source_ref: "INV-2292", lines: "DISH-LIQ-1 x2 @1200.00" },
    ]);
    expect(await outcomesOf(admin.orgId, importId)).toEqual({ "INV-2291": "imported", "INV-2292": "imported", "INV-2300": "failed", "INV-2301": "failed" });
    const reasons = await withTestDb(async (db) => (await db.query<{ reason: string }>("SELECT reason FROM import_outcomes WHERE org_id = $1 AND outcome = 'failed' ORDER BY order_ref", [admin.orgId])).rows);
    expect(reasons[0]!.reason).toMatch(/No customer with the email nobody@unknown.pk/);
    expect(reasons[1]!.reason).toMatch(/Not in your company's catalog: OIL-CAN-50/);
  });
});

describe("never a duplicate", () => {
  it("the same envelope delivered twice saves each order once", async () => {
    const admin = await freshAdmin("consume-twice");
    const { importId, messages } = await startImport(admin);
    await deliver(messages);
    const calls = await deliver(messages); // Cloudflare delivered it again
    expect(calls.ack).toBe(messages.length);
    expect(await ordersFromImports(admin.orgId)).toHaveLength(2);
    expect(Object.keys(await outcomesOf(admin.orgId, importId))).toHaveLength(4);
  });

  it("two copies of one envelope processed at the same moment still save each order once", async () => {
    const admin = await freshAdmin("consume-race");
    const { messages } = await startImport(admin);
    await Promise.all([deliver(messages), deliver(messages)]);
    expect(await ordersFromImports(admin.orgId)).toHaveLength(2);
  });

  it("the same file imported again next week saves nothing new and says already_imported", async () => {
    const admin = await freshAdmin("consume-again");
    await deliver((await startImport(admin)).messages);
    const again = await startImport(admin);
    await deliver(again.messages);
    expect(await ordersFromImports(admin.orgId)).toHaveLength(2);
    expect(await outcomesOf(admin.orgId, again.importId)).toMatchObject({ "INV-2291": "already_imported", "INV-2292": "already_imported" });
  });
});

describe("authority at run time", () => {
  // 60 one-line orders = two envelopes (50 + 10 rows).
  const big = [HEADER, ...Array.from({ length: 60 }, (_, i) => `BIG-${i + 1},2024-04-01,admin@gulberggrocery.pk,ATTA-10,1,100`)].join("\n");

  for (const change of ["demoted to member", "removed from the company"] as const) {
    it(`an admin ${change} mid-import: the remaining envelopes are refused and nothing more is written`, async () => {
      const admin = await freshAdmin(`consume-${change.split(" ")[0]}`);
      const { importId, messages } = await startImport(admin, big);
      expect(messages).toHaveLength(2);

      await deliver([messages[0]!]);
      expect(await ordersFromImports(admin.orgId)).toHaveLength(50);

      if (change === "demoted to member") await setRole(admin, "member");
      else await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?`).bind(admin.userId, admin.orgId).run();

      const calls = await deliver([messages[1]!]);
      expect(calls).toEqual({ ack: 1, retry: [] }); // refused, not retried
      expect(await ordersFromImports(admin.orgId)).toHaveLength(50);
      expect(await stoppedReason(admin.orgId, importId)).toMatch(change === "demoted to member" ? /no longer an admin/ : /no longer a member/);
      const outcomes = await outcomesOf(admin.orgId, importId);
      expect(Object.values(outcomes).filter((o) => o === "refused")).toHaveLength(10);
    });
  }

  it("once stopped, an import stays stopped even if the person is made admin again", async () => {
    const admin = await freshAdmin("consume-stays-stopped");
    const { messages } = await startImport(admin, big);
    await setRole(admin, "member");
    await deliver([messages[0]!]);
    await setRole(admin, "admin");
    await deliver([messages[1]!]);
    expect(await ordersFromImports(admin.orgId)).toHaveLength(0);
  });
});

describe("tenant isolation", () => {
  it("an envelope can't write into another company, whatever import ID it names", async () => {
    const a = await freshAdmin("consume-iso-a");
    const b = await freshAdmin("consume-iso-b");
    const fromA = await startImport(a);
    // B's envelope pointing at A's import ID, and A's orders under B's tenant.
    const forged = fromA.messages.map((m) => ({ ...m, tenant: { orgId: b.orgId, userId: b.userId, requestId: "forged" } }));
    const calls = await deliver(forged);
    expect(calls.ack).toBe(forged.length); // dropped, not retried
    expect(await ordersFromImports(a.orgId)).toHaveLength(0);
    expect(await ordersFromImports(b.orgId)).toHaveLength(0);
    expect(await outcomesOf(a.orgId, fromA.importId)).toMatchObject({}); // only the file-rejected ones, none here
    expect(Object.keys(await outcomesOf(a.orgId, fromA.importId))).toHaveLength(0);
  });

  it("a dedicated company's import lands in its own database, not the shared one", async () => {
    const indus = await newUser("consume-indus");
    await setTier(indus.orgId, "dedicated");
    await seedCompany(indus.orgId, "indus");
    await refillWrites(indus);
    const { messages } = await startImport(indus);
    await deliver(messages);
    const count = (which: "shared" | "indus") =>
      withTestDb(async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND source_ref IS NOT NULL", [indus.orgId])).rows[0]!.n, which);
    expect(await count("indus")).toBe(2);
    expect(await count("shared")).toBe(0);
  });
});

describe("retries and the dead-letter queue", () => {
  it("a database failure retries the envelope, waiting longer on each try, and writes nothing", async () => {
    const admin = await freshAdmin("consume-retry");
    const { messages } = await startImport(admin);
    // The company's database can't be reached (a broken route stands in for Neon being down).
    await setTier(admin.orgId, "dedicated", "HYPERDRIVE_MISSING");
    const first = await deliver(messages, undefined, 1);
    const third = await deliver(messages, undefined, 3);
    expect(first).toEqual({ ack: 0, retry: [{ delaySeconds: 30 }] });
    expect(third).toEqual({ ack: 0, retry: [{ delaySeconds: 90 }] });
    await setTier(admin.orgId, "shared");
    expect(await ordersFromImports(admin.orgId)).toHaveLength(0);
  });

  it("an envelope that gave up is recorded as failed, so the import still finishes, and no order is written", async () => {
    const admin = await freshAdmin("consume-dlq");
    const { importId, messages } = await startImport(admin);
    const calls = await deliver(messages, "stockroom-inventory-imports-dlq");
    expect(calls.ack).toBe(messages.length);
    expect(await ordersFromImports(admin.orgId)).toHaveLength(0);
    const outcomes = await outcomesOf(admin.orgId, importId);
    expect(Object.values(outcomes)).toEqual(["failed", "failed", "failed", "failed"]);
  });
});

describe("get_import_status", () => {
  type Status = { state: string; imported: number; already_imported: number; failed: number; refused: number; waiting: number; failure_kinds: { kind: string; orders: number }[]; failed_examples: { order_ref: string; rows: number[] }[] };
  const status = async (user: TestUser, args: Record<string, unknown> = {}) => {
    const reply = await callTool("get_import_status", args, user);
    return { reply, s: reply.result?.structuredContent as Status | undefined, text: reply.result?.content[0]?.text ?? "" };
  };

  it("is in progress until every order has an outcome, then finished, counted from the slips", async () => {
    const admin = await freshAdmin("status-flow");
    const { importId, messages } = await startImport(admin);
    let { s, text } = await status(admin, { import_id: importId });
    expect(s).toMatchObject({ state: "in_progress", waiting: 4, imported: 0 });
    expect(text).toMatch(/Check again in about 30 seconds/);

    await deliver(messages);
    await deliver(messages); // a second delivery must not change any count
    ({ s, text } = await status(admin)); // no import_id: the latest one
    expect(s).toMatchObject({ state: "finished", imported: 2, failed: 2, refused: 0, waiting: 0 });
    expect(s!.failure_kinds).toEqual([{ kind: "unknown SKU", orders: 1 }, { kind: "unknown customer", orders: 1 }]);
    expect(s!.failed_examples.map((f) => [f.order_ref, f.rows])).toEqual([["INV-2300", [5]], ["INV-2301", [6]]]);
    expect(text).toMatch(/Import \d+ is finished/);
    expect(text).toMatch(/INV-2300 \(row 5\): No customer/);
  });

  it("keeps a big failure list small: kinds plus the first 10 examples", async () => {
    const admin = await freshAdmin("status-big");
    const rows = Array.from({ length: 40 }, (_, i) => `BAD-${i + 1},2024-04-01,admin@gulberggrocery.pk,NOPE-${i},1,1`);
    const { messages } = await startImport(admin, [HEADER, ...rows].join("\n"));
    await deliver(messages);
    const { s, text } = await status(admin);
    expect(s).toMatchObject({ failed: 40, failure_kinds: [{ kind: "unknown SKU", orders: 40 }] });
    expect(s!.failed_examples).toHaveLength(10);
    expect(text).toMatch(/First 10 of 40 failed orders/);
  });

  it("shows a stopped import with its reason", async () => {
    const admin = await freshAdmin("status-stopped");
    const { messages } = await startImport(admin);
    await setRole(admin, "member");
    await deliver(messages);
    const { s, text } = await status(admin);
    expect(s).toMatchObject({ state: "stopped", refused: 4, imported: 0, waiting: 0 });
    expect(text).toMatch(/was stopped: .*no longer an admin/);
  });

  it("only the person's own imports, in this company: anyone else gets the same 'no import' answer", async () => {
    const a = await freshAdmin("status-iso-a");
    const { importId } = await startImport(a);
    const b = await freshAdmin("status-iso-b");
    const colleague = await joinCompany(await newUser("status-colleague"), a.orgId, "admin");
    for (const other of [b, colleague]) {
      const { reply, text } = await status(other, { import_id: importId });
      expect(reply.result?.isError).toBe(true);
      expect(text).toBe(`You have no import ${importId} in this company. Leave out import_id to see your latest import.`);
    }
    expect((await status(b)).text).toMatch(/haven't started an import/);
  });
});
