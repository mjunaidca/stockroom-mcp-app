// Prompt 4: the tenant router. A shared-tier company's queries go to the
// shared database; a dedicated company's go to its own database; the tools
// can't tell the difference, and a routing problem never falls back to the
// shared database.
import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "../helpers";
import { seedCompany, setTier, withTestDb, type TestDb } from "../sales-db";
import { newUser, type TestUser } from "../users";

let shared: TestUser; // a small distributor on the shared tier
let indus: TestUser; // Indus Retail, on its own database

const ordersIn = (which: TestDb, orgId: string) =>
  withTestDb(async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId])).rows[0]!.n, which);

const order = { customer_email: "orders@alnoor-mart.pk", order_date: "2026-11-21", items: [{ sku: "TEA-GRN-25", quantity: 2 }], allow_duplicate: true };

beforeAll(async () => {
  shared = await newUser("router-shared");
  indus = await newUser("router-indus");
  await seedCompany(shared.orgId, "shared");
  await setTier(indus.orgId, "dedicated");
  await seedCompany(indus.orgId, "indus");
});

describe("the tenant router", () => {
  it("each company's data lives only in its own database", async () => {
    expect(await ordersIn("shared", shared.orgId)).toBeGreaterThan(0);
    expect(await ordersIn("indus", shared.orgId)).toBe(0);
    expect(await ordersIn("indus", indus.orgId)).toBeGreaterThan(0);
    expect(await ordersIn("shared", indus.orgId)).toBe(0);
  });

  it("the same tool reads each company's own database", async () => {
    for (const user of [shared, indus]) {
      const reply = await callTool("list_orders", { limit: 5 }, user);
      expect(reply.result?.isError).toBeFalsy();
      expect((reply.result?.structuredContent?.orders as unknown[]).length).toBe(5);
    }
  });

  it("a dedicated company's write lands in its own database, not the shared one", async () => {
    const before = { indus: await ordersIn("indus", indus.orgId), shared: await ordersIn("shared", indus.orgId) };
    const reply = await callTool("create_order", order, indus);
    expect(reply.result?.isError).toBeFalsy();
    expect(await ordersIn("indus", indus.orgId)).toBe(before.indus + 1);
    expect(await ordersIn("shared", indus.orgId)).toBe(before.shared);
  });

  it("the dedicated database still enforces row-level security", async () => {
    // Plant a row for ANOTHER company inside Indus's database (a bad restore,
    // a routing bug). Indus's queries still can't see it.
    await seedCompany(shared.orgId, "indus");
    const mine = await callTool("answer_business_question", { question: "repeat_customers", limit: 50 }, indus);
    const all = await withTestDb(async (db) => (await db.query<{ n: number }>("SELECT count(DISTINCT org_id)::int AS n FROM orders")).rows[0]!.n, "indus");
    expect(all).toBeGreaterThanOrEqual(2);
    const schema = await callTool("describe_schema", {}, indus);
    const ordersTable = (schema.result?.structuredContent?.tables as { table: string; rowsForYourCompany: number }[]).find((t) => t.table === "orders");
    expect(ordersTable?.rowsForYourCompany).toBe(await ordersIn("indus", indus.orgId));
    expect(mine.result?.isError).toBeFalsy();
    // Clean up the planted company so later tests see Indus alone.
    await withTestDb(async (db) => {
      for (const table of ["order_items", "orders", "customers", "products"]) {
        await db.query(`DELETE FROM ${table} WHERE org_id = $1`, [shared.orgId]);
      }
    }, "indus");
  });

  it("a dedicated company whose binding is missing is refused, never sent to the shared database", async () => {
    const lost = await newUser("router-lost");
    await setTier(lost.orgId, "dedicated", "HYPERDRIVE_NOPE");
    const reply = await callTool("create_order", order, lost);
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toContain("could not be reached");
    expect(await ordersIn("shared", lost.orgId)).toBe(0);
  });
});
