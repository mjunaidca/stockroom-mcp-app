// Step 12: starting an import (the producer side). What matters: a bad FILE
// is refused whole, a bad ROW fails only its order, an order is never split
// between envelopes, only admins can start one, every envelope carries the
// verified tenant, and nothing is written to orders until the consumer runs.
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { callTool, refillWrites } from "./helpers";
import { seedCompany, withTestDb } from "./sales-db";
import { joinCompany, newUser, type TestUser } from "./users";
import { packEnvelopes, parseImport, ROWS_PER_ENVELOPE, type ImportMessage, type ImportOrder } from "../src/sales/imports";

const HEADER = "order_ref,order_date,customer_email,sku,quantity,unit_price";
const TODAY = "2026-11-30";

describe("reading the file", () => {
  it("groups rows into orders by order_ref and keeps the file's price", () => {
    const csv = [HEADER, "INV-1,2024-03-02,A@X.PK,oil-can-5,10,2450", "INV-2,2024-03-03,b@x.pk,ATTA-10,2,900.5", "INV-1,2024-03-02,a@x.pk,TEA-GRN-25,4,890"].join("\n");
    const parsed = parseImport(csv, TODAY);
    expect(parsed).toMatchObject({ ok: true, rowCount: 3, rejected: [] });
    if (!parsed.ok) return;
    expect(parsed.orders).toEqual([
      { ref: "INV-1", date: "2024-03-02", customerEmail: "a@x.pk", rows: [2, 4], lines: [{ sku: "OIL-CAN-5", quantity: 10, unitPrice: 2450 }, { sku: "TEA-GRN-25", quantity: 4, unitPrice: 890 }] },
      { ref: "INV-2", date: "2024-03-03", customerEmail: "b@x.pk", rows: [3], lines: [{ sku: "ATTA-10", quantity: 2, unitPrice: 900.5 }] },
    ]);
  });

  it("accepts columns in any order, extra columns, quotes, CRLF and blank lines", () => {
    const csv = 'notes,sku,quantity,unit_price,order_ref,order_date,customer_email\r\n"Rush, call first",OIL-CAN-5,1,10,INV-9,2024-01-01,a@x.pk\r\n\r\n"He said ""fine""",ATTA-10,2,20,INV-9,2024-01-01,a@x.pk\r\n';
    const parsed = parseImport(csv, TODAY);
    expect(parsed.ok && parsed.orders.map((o) => [o.ref, o.lines.length, o.rows])).toEqual([["INV-9", 2, [2, 4]]]);
  });

  it("refuses a FILE problem outright: missing column, too many rows, too big, a quote that never closes", () => {
    expect(parseImport("order_ref,sku\nINV-1,OIL", TODAY)).toMatchObject({ ok: false, message: expect.stringMatching(/Missing: order_date, customer_email, quantity, unit_price/) });
    const many = [HEADER, ...Array.from({ length: 1001 }, (_, i) => `INV-${i},2024-01-01,a@x.pk,OIL-CAN-5,1,1`)].join("\n");
    expect(parseImport(many, TODAY)).toMatchObject({ ok: false, message: expect.stringMatching(/1001 rows; one import takes at most 1000/) });
    expect(parseImport(HEADER + "\n" + "x".repeat(100_001), TODAY)).toMatchObject({ ok: false, message: expect.stringMatching(/at most 100 KB/) });
    expect(parseImport(HEADER + '\nINV-1,"2024-01-01,a@x.pk', TODAY)).toMatchObject({ ok: false, message: expect.stringMatching(/never closes/) });
    expect(parseImport(HEADER, TODAY)).toMatchObject({ ok: false, message: expect.stringMatching(/no rows/) });
  });

  it("fails only the ORDER a bad row belongs to, with the row number and a reason", () => {
    const rows = [
      "OK-1,2024-01-01,a@x.pk,OIL-CAN-5,1,10",
      "BAD-DATE,2024-02-31,a@x.pk,OIL-CAN-5,1,10",
      "FUTURE,2027-01-01,a@x.pk,OIL-CAN-5,1,10",
      "BAD-QTY,2024-01-01,a@x.pk,OIL-CAN-5,0,10",
      "BAD-PRICE,2024-01-01,a@x.pk,OIL-CAN-5,1,12.345",
      "BAD-SKU,2024-01-01,a@x.pk,OIL CAN,1,10",
      "TWICE,2024-01-01,a@x.pk,OIL-CAN-5,1,10",
      "TWICE,2024-01-01,a@x.pk,OIL-CAN-5,2,10",
      "MIXED,2024-01-01,a@x.pk,OIL-CAN-5,1,10",
      "MIXED,2024-01-02,a@x.pk,ATTA-10,1,10",
      ",2024-01-01,a@x.pk,OIL-CAN-5,1,10",
    ];
    const parsed = parseImport([HEADER, ...rows].join("\n"), TODAY);
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.orders.map((o) => o.ref)).toEqual(["OK-1"]);
    const why = Object.fromEntries(parsed.rejected.map((r) => [r.ref, r.reason]));
    expect(why["BAD-DATE"]).toMatch(/Row 3: .*real date/);
    expect(why["FUTURE"]).toMatch(/in the future/);
    expect(why["BAD-QTY"]).toMatch(/whole number from 1/);
    expect(why["BAD-PRICE"]).toMatch(/at most 2 decimals/);
    expect(why["BAD-SKU"]).toMatch(/letters, digits and dashes/);
    expect(why["TWICE"]).toMatch(/appears twice/);
    expect(why["MIXED"]).toMatch(/disagree/);
    expect(why["row-12"]).toMatch(/order_ref/);
    // Every row of a failed order is reported, so the admin finds them all.
    expect(parsed.rejected.find((r) => r.ref === "MIXED")!.rows).toEqual([10, 11]);
  });
});

describe("packing envelopes", () => {
  const order = (ref: string, lines: number): ImportOrder => ({
    ref,
    date: "2024-01-01",
    customerEmail: "a@x.pk",
    rows: Array.from({ length: lines }, (_, i) => i + 2),
    lines: Array.from({ length: lines }, (_, i) => ({ sku: `SKU-${i}`, quantity: 1, unitPrice: 1 })),
  });

  it("never splits an order, and never puts more than 50 rows in an envelope", () => {
    // 30 + 30 rows: the second order doesn't fit beside the first, so it
    // starts the next envelope instead of being cut in two.
    const sizes = [30, 30, 20, 50, 1, 49, 3];
    const envelopes = packEnvelopes(sizes.map((n, i) => order(`O-${i}`, n)));
    expect(envelopes.map((e) => e.map((o) => o.ref))).toEqual([["O-0"], ["O-1", "O-2"], ["O-3"], ["O-4", "O-5"], ["O-6"]]);
    for (const e of envelopes) expect(e.reduce((n, o) => n + o.lines.length, 0)).toBeLessThanOrEqual(ROWS_PER_ENVELOPE);
    expect(envelopes.flat().map((o) => o.ref)).toEqual(sizes.map((_, i) => `O-${i}`));
  });
});

describe("bulk_import_orders", () => {
  let admin: TestUser;
  let member: TestUser;
  let sent: ImportMessage[];

  const csv = [
    HEADER,
    "INV-2291,2024-03-02,admin@gulberggrocery.pk,ATTA-10,10,2450",
    "INV-2291,2024-03-02,admin@gulberggrocery.pk,DET-2KG,4,890",
    "INV-2292,2024-03-03,buying@capitalstores.pk,DISH-LIQ-1,2,1200",
    "INV-2293,2024-02-30,buying@capitalstores.pk,DISH-LIQ-1,2,1200",
  ].join("\n");

  const imports = (orgId: string) =>
    withTestDb(async (db) => (await db.query("SELECT import_id, started_by, row_count, order_count, batch_count, stopped_reason FROM imports WHERE org_id = $1", [orgId])).rows);
  const outcomes = (orgId: string) =>
    withTestDb(async (db) => (await db.query("SELECT order_ref, outcome, rows, reason FROM import_outcomes WHERE org_id = $1 ORDER BY order_ref", [orgId])).rows);
  const imported = (orgId: string) =>
    withTestDb(async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND source_ref IS NOT NULL", [orgId])).rows[0]!.n);

  beforeAll(async () => {
    admin = await newUser("import-admin");
    member = await joinCompany(await newUser("import-member"), admin.orgId, "member");
    await seedCompany(admin.orgId);
  });

  beforeEach(async () => {
    await refillWrites(admin, member);
    sent = [];
    // Catch what would go on the queue. The consumer is tested on its own.
    vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async (messages) => {
      for (const m of messages) sent.push(m.body as ImportMessage);
      return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } } as QueueSendBatchResponse;
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it("is for admins only", async () => {
    const reply = await callTool("bulk_import_orders", { csv }, member);
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toMatch(/only company admins can import orders/);
    expect(sent).toHaveLength(0);
  });

  it("answers at once with an import ID, queues whole orders with the verified tenant, and writes no order yet", async () => {
    const reply = await callTool("bulk_import_orders", { csv }, admin);
    expect(reply.result?.isError).toBeFalsy();
    const out = reply.result!.structuredContent as { import_id: number };
    expect(out).toMatchObject({ rows: 4, orders: 3, queued_orders: 2, batches: 1, rejected_count: 1 });
    expect(reply.result!.content[0]!.text).toMatch(/nothing is saved yet/);

    expect(sent).toHaveLength(1);
    expect(sent[0]!.tenant).toMatchObject({ orgId: admin.orgId, userId: admin.userId });
    expect(sent[0]!.importId).toBe(out.import_id);
    expect(sent[0]!.orders.map((o) => o.ref)).toEqual(["INV-2291", "INV-2292"]);

    expect(await imports(admin.orgId)).toEqual([
      { import_id: out.import_id, started_by: admin.userId, row_count: 4, order_count: 3, batch_count: 1, stopped_reason: null },
    ]);
    // The order the file ruled out is recorded now; the others wait for the consumer.
    expect(await outcomes(admin.orgId)).toEqual([{ order_ref: "INV-2293", outcome: "failed", rows: [5], reason: expect.stringMatching(/real date/) }]);
    expect(await imported(admin.orgId)).toBe(0);
  });

  it("starts nothing when no order in the file can be imported", async () => {
    const other = await newUser("import-empty");
    await refillWrites(other);
    const reply = await callTool("bulk_import_orders", { csv: `${HEADER}\nX-1,not-a-date,a@x.pk,ATTA-10,1,1` }, other);
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toMatch(/nothing was started/);
    expect(await imports(other.orgId)).toEqual([]);
    expect(sent).toHaveLength(0);
  });

  it("if the queue can't take the envelopes, the import is stopped with a reason (so it never waits forever)", async () => {
    const other = await newUser("import-queue-down");
    await refillWrites(other);
    vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockRejectedValue(new Error("queue unavailable"));
    const reply = await callTool("bulk_import_orders", { csv }, other);
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toMatch(/could not be queued/);
    expect((await imports(other.orgId))[0]).toMatchObject({ stopped_reason: expect.stringMatching(/could not be queued/) });
  });
});
