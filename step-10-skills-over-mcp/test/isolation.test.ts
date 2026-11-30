// The step's promise: a company sees only its own sales, every member of the
// company sees the same sales, and only admins can use admin tools.
// Two companies, three people:
//   Ayesha: admin of her own company (which has sales data)
//   Bilal:  member of Ayesha's company (plus admin of his personal one)
//   Chen:   admin of a third company, unrelated (no sales data)
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "./helpers";
import { seedCompany, withTestDb } from "./sales-db";
import { joinCompany, newUser, type TestUser } from "./users";

let ayesha: TestUser;
let bilal: TestUser;
let bilalInAyeshas: TestUser;
let chen: TestUser;

// A customer only Ayesha's company has, so a leak would be easy to spot.
const SECRET_CUSTOMER = "Ayesha Only Traders";

beforeAll(async () => {
  ayesha = await newUser("ayesha");
  bilal = await newUser("bilal");
  bilalInAyeshas = await joinCompany(bilal, ayesha.orgId, "member");
  chen = await newUser("chen");
  await seedCompany(ayesha.orgId);
  await withTestDb(async (db) => {
    const { rows } = await db.query<{ customer_id: number }>(
      `INSERT INTO customers (org_id, email, name, city) VALUES ($1, 'secret@ayesha-only.pk', $2, 'Karachi') RETURNING customer_id`,
      [ayesha.orgId, SECRET_CUSTOMER],
    );
    const { rows: [order] } = await db.query<{ order_id: number }>(
      `INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ($1, 'SO-9999', $2, '2026-11-01') RETURNING order_id`,
      [ayesha.orgId, rows[0]!.customer_id],
    );
    // Big enough to make this customer the company's best one.
    await db.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, $2, product_id, 5000, list_price FROM products WHERE org_id = $1 AND sku = 'SAF-10'`,
      [ayesha.orgId, order!.order_id],
    );
  });
});

// The company's customers, biggest first (Step 10: biggest customers are
// get_sales_summary's alone).
const customersOf = async (user: TestUser) => {
  const reply = await callTool("get_sales_summary", { group_by: "customer", limit: 50 }, user);
  return (reply.result?.structuredContent?.groups as { customer: string }[]).map((row) => row.customer);
};

describe("each company sees only its own sales", () => {
  it("the company's admin sees its data", async () => {
    expect((await customersOf(ayesha))[0]).toBe(SECRET_CUSTOMER);
  });

  it("a member of the same company sees the same data", async () => {
    // Sales belong to the company, not to one person (unlike the notes of step 4).
    expect(await customersOf(bilalInAyeshas)).toEqual(await customersOf(ayesha));
  });

  for (const [who, user] of [
    ["Bilal in his personal company", () => bilal],
    ["a user in another company", () => chen],
  ] as const) {
    it(`${who} sees none of it, in any tool`, async () => {
      expect(await customersOf(user())).toEqual([]);

      const schema = await callTool("describe_schema", { include_staging: true }, user());
      const tables = schema.result?.structuredContent?.tables as { rowsForYourCompany: number }[];
      expect(tables.every((t) => t.rowsForYourCompany === 0)).toBe(true);

      for (const comparison of ["customer_details", "revenue_by_product"]) {
        const compared = await callTool("compare_designs", { comparison }, user());
        expect(JSON.stringify(compared.result)).not.toContain(SECRET_CUSTOMER);
        expect(compared.result?.structuredContent?.normalized).toEqual([]);
      }
    });
  }

  it("the database itself refuses a row that points at another company's row", async () => {
    // The foreign key is (org_id, customer_id), so Chen's company can't place
    // an order for Ayesha's customer, even with a correct customer_id.
    const error = await withTestDb(async (db) => {
      const { rows } = await db.query<{ customer_id: number }>(
        `SELECT customer_id FROM customers WHERE org_id = $1 AND name = $2`,
        [ayesha.orgId, SECRET_CUSTOMER],
      );
      return db
        .query(`INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ($1, 'SO-1', $2, '2026-11-01')`, [
          chen.orgId,
          rows[0]!.customer_id,
        ])
        .then(() => null, (e: Error) => e.message);
    });
    expect(error).toContain("violates foreign key constraint");
  });
});

describe("list_company_members is admin only", () => {
  it("an admin sees everyone in their company, and only them", async () => {
    const reply = await callTool("list_company_members", {}, ayesha);
    const members = reply.result?.structuredContent?.members as { email: string; role: string }[];
    expect(members).toHaveLength(2);
    expect(members.map((m) => m.role).sort()).toEqual(["admin", "member"]);
    expect(members.some((m) => m.email.startsWith("chen-"))).toBe(false);
  });

  it("a member gets a clear permission error", async () => {
    const reply = await callTool("list_company_members", {}, bilalInAyeshas);
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toContain("Permission denied (403)");
    expect(reply.result?.structuredContent).toBeUndefined();
  });

  it("the same person is an admin in their own company", async () => {
    // Bilal's role depends on which company his token is for.
    const reply = await callTool("list_company_members", {}, bilal);
    expect(reply.result?.isError).toBeFalsy();
    expect(reply.result?.structuredContent?.members).toHaveLength(1);
  });

  it("a demotion takes effect on the very next call, with the same token", async () => {
    const setRole = (role: string) =>
      env.DB.prepare(`UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?`)
        .bind(role, ayesha.userId, ayesha.orgId)
        .run();
    await setRole("member");
    const demoted = await callTool("list_company_members", {}, ayesha);
    await setRole("admin");
    expect(demoted.result?.isError).toBe(true);
  });
});
