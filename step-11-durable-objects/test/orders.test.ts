// The step's three new tools, against the demo data copied into one company:
// list_orders (paging), get_sales_summary (totals) and create_order (writes).
import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "./helpers";
import { seedCompany, withTestDb } from "./sales-db";
import { newUser, type TestUser } from "./users";

let owner: TestUser;
type Order = { order_number: string; order_date: string; customer: string; total: number };

const list = async (args: Record<string, unknown>) => (await callTool("list_orders", args, owner)).result!;
const create = async (args: Record<string, unknown>, as = owner) => (await callTool("create_order", args, as)).result!;
const orderCount = () =>
  withTestDb(async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [owner.orgId])).rows[0]!.n);

beforeAll(async () => {
  owner = await newUser("orders-owner");
  await seedCompany(owner.orgId);
});

describe("list_orders", () => {
  it("returns the newest page first, with a total and a cursor", async () => {
    const page = await list({});
    const orders = page.structuredContent?.orders as Order[];
    expect(orders).toHaveLength(20);
    expect(page.structuredContent?.total_matching).toBe(170);
    expect(page.structuredContent?.next_cursor).toEqual(expect.any(String));
    const dates = orders.map((o) => o.order_date);
    expect([...dates].sort().reverse()).toEqual(dates);
  });

  it("pages through every order exactly once", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await list({ limit: 50, ...(cursor ? { cursor } : {}) });
      expect(page.isError).toBeFalsy();
      seen.push(...(page.structuredContent?.orders as Order[]).map((o) => o.order_number));
      cursor = (page.structuredContent?.next_cursor as string | null) ?? undefined;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(4); // 50 + 50 + 50 + 20
    expect(seen).toHaveLength(170);
    expect(new Set(seen).size).toBe(170);
  });

  it("filters by period, customer and product", async () => {
    const march = await list({ from: "2026-03-01", to: "2026-03-31", limit: 50 });
    for (const o of march.structuredContent?.orders as Order[]) expect(o.order_date.startsWith("2026-03")).toBe(true);

    const alNoor = await list({ customer: "al-noor", limit: 50 });
    const byName = alNoor.structuredContent?.orders as Order[];
    expect(byName.length).toBeGreaterThan(0);
    for (const o of byName) expect(o.customer).toBe("Al-Noor Mart");
    const byEmail = await list({ customer: "ORDERS@alnoor-mart.pk", limit: 50 });
    expect(byEmail.structuredContent?.total_matching).toBe(alNoor.structuredContent?.total_matching);

    const oil = await list({ product: "oil-can-5", limit: 5 });
    expect(oil.structuredContent?.total_matching).toBeGreaterThan(0);
    expect(oil.structuredContent?.total_matching).toBeLessThan(170);
  });

  it("treats % and _ in a filter as plain characters", async () => {
    const page = await list({ customer: "%%" });
    expect(page.structuredContent?.total_matching).toBe(0);
  });

  it("refuses a cursor from a different search, or one it never gave out", async () => {
    const first = await list({ customer: "al-noor", limit: 2 });
    const cursor = first.structuredContent?.next_cursor as string;
    const other = await list({ customer: "lahore", limit: 2, cursor });
    expect(other.isError).toBe(true);
    expect(other.content[0]!.text).toContain("different filters");
    const fake = await list({ cursor: "not-a-cursor" });
    expect(fake.isError).toBe(true);
  });
});

describe("get_sales_summary", () => {
  it("gives totals and months that add up to the same revenue as step 05", async () => {
    const result = (await callTool("get_sales_summary", { group_by: "month", limit: 50 }, owner)).result!;
    const totals = result.structuredContent?.totals as { orders: number; revenue: number };
    expect(totals.orders).toBe(170);
    expect(totals.revenue).toBeCloseTo(8_724_670, 2);
    const months = result.structuredContent?.groups as { revenue: number }[];
    expect(months).toHaveLength(12);
    expect(months.reduce((sum, m) => sum + m.revenue, 0)).toBeCloseTo(totals.revenue, 2);
  });

  it("ranks products and customers, and stays small", async () => {
    const products = (await callTool("get_sales_summary", { group_by: "product", limit: 3 }, owner)).result!;
    expect(products.structuredContent?.groups).toHaveLength(3);
    expect(products.structuredContent?.truncated).toBe(true);
    const customers = (await callTool("get_sales_summary", { group_by: "customer", from: "2026-01-01", to: "2026-01-31" }, owner)).result!;
    expect((customers.structuredContent?.totals as { orders: number }).orders).toBeLessThan(170);
  });
});

describe("create_order", () => {
  const order = { customer_email: "orders@alnoor-mart.pk", order_date: "2026-11-20", items: [{ sku: "oil-can-5", quantity: 3 }, { sku: "TEA-GRN-25", quantity: 10 }] };

  it("records an order and its lines at today's list price, with the next number", async () => {
    const before = await withTestDb(async (db) =>
      (await db.query<{ n: number }>("SELECT max(substring(order_number FROM 4)::int)::int AS n FROM orders WHERE org_id = $1", [owner.orgId])).rows[0]!.n,
    );
    const result = await create(order);
    expect(result.isError).toBeFalsy();
    const created = result.structuredContent as { order_number: string; total: number; duplicate: boolean; lines: { sku: string; unit_price: number }[] };
    expect(created.order_number).toBe(`SO-${before + 1}`);
    expect(created.duplicate).toBe(false);
    // OIL-CAN-5 is 2,690 PKR since June; TEA-GRN-25 lists at 380.
    expect(created.lines).toEqual([
      expect.objectContaining({ sku: "OIL-CAN-5", unit_price: 2690 }),
      expect.objectContaining({ sku: "TEA-GRN-25", unit_price: 380 }),
    ]);
    expect(created.total).toBe(3 * 2690 + 10 * 380);

    // Recorded as the signed-in user, and visible to list_orders.
    const createdBy = await withTestDb(async (db) =>
      (await db.query<{ created_by: string }>("SELECT created_by FROM orders WHERE org_id = $1 AND order_number = $2", [owner.orgId, created.order_number])).rows[0]!.created_by,
    );
    expect(createdBy).toBe(owner.userId);
    const found = await list({ product: "TEA-GRN-25" });
    expect((found.structuredContent?.orders as Order[]).map((o) => o.order_number)).toContain(created.order_number);
  });

  it("returns the same order instead of recording a retry twice, unless asked", async () => {
    const count = await orderCount();
    const retry = await create(order);
    expect(retry.structuredContent?.duplicate).toBe(true);
    expect(await orderCount()).toBe(count);
    const second = await create({ ...order, allow_duplicate: true });
    expect(second.structuredContent?.duplicate).toBe(false);
    expect(await orderCount()).toBe(count + 1);
  });

  it("records nothing when one SKU is unknown, and names it", async () => {
    const count = await orderCount();
    const result = await create({ ...order, items: [{ sku: "OIL-CAN-5", quantity: 1 }, { sku: "NO-SUCH-1", quantity: 1 }] });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("NO-SUCH-1");
    expect(await orderCount()).toBe(count);
  });

  it("refuses an unknown customer, a repeated SKU, a future date and bad quantities", async () => {
    const stranger = await create({ ...order, customer_email: "nobody@nowhere.pk" });
    expect(stranger.isError).toBe(true);
    expect(stranger.content[0]!.text).toContain("No customer with the email nobody@nowhere.pk");
    expect((await create({ ...order, items: [{ sku: "OIL-CAN-5", quantity: 1 }, { sku: "oil-can-5", quantity: 2 }] })).isError).toBe(true);
    expect((await create({ ...order, order_date: "2099-01-01" })).isError).toBe(true);
    expect((await create({ ...order, items: [{ sku: "OIL-CAN-5", quantity: 0 }] })).isError).toBe(true);
    expect((await create({ ...order, items: [] })).isError).toBe(true);
  });

  it("gives two orders placed at the same moment two different numbers", async () => {
    const [a, b] = await Promise.all([
      create({ ...order, items: [{ sku: "SAF-10", quantity: 1 }], allow_duplicate: true }),
      create({ ...order, items: [{ sku: "SAF-10", quantity: 2 }], allow_duplicate: true }),
    ]);
    expect(a.isError).toBeFalsy();
    expect(b.isError).toBeFalsy();
    expect(a.structuredContent?.order_number).not.toBe(b.structuredContent?.order_number);
  });
});
