// The demo company that owns the sample data the migrations load. It is not a
// real Better Auth organization, so nobody can sign in to it; db/seed.ts copies
// its rows into a real company so a signed-in account can see them.
export const DEMO_ORG_ID = "demo-company";

// Anything with a query(sql, params) method: a node-postgres Client in Node
// (db/seed.ts) or in the Workers runtime (the tests).
export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rowCount: number | null }>;
}

// The tables to copy, parents before children so every foreign key finds its
// row. Each copy keeps the demo's ids; that is safe because org_id is part of
// every key, so (your company, customer 3) and (demo, customer 3) are
// different rows.
const TABLES = [
  ["staging.flat_sales", "row_no, order_number, order_date, customer_name, customer_email, customer_city, product_sku, product_name, category, category_buyer, unit_price, quantity"],
  ["categories", "category_id, name, buyer"],
  ["products", "product_id, sku, name, category_id, list_price"],
  ["customers", "customer_id, email, name, city"],
  ["orders", "order_id, order_number, customer_id, order_date"],
  ["order_items", "order_id, product_id, quantity, unit_price"],
] as const;

// Copies the demo company's sample data into another company, in one
// transaction. Refuses if that company already has sales data, so running it
// twice can never double the numbers.
export async function copyDemoInto(db: Queryable, orgId: string): Promise<"copied" | "already has data"> {
  if (orgId === DEMO_ORG_ID) throw new Error("Pick a real company, not the demo company itself.");
  await db.query("BEGIN");
  try {
    const existing = await db.query("SELECT 1 FROM orders WHERE org_id = $1 LIMIT 1", [orgId]);
    if (existing.rowCount) {
      await db.query("ROLLBACK");
      return "already has data";
    }
    for (const [table, columns] of TABLES) {
      await db.query(
        `INSERT INTO ${table} (org_id, ${columns}) SELECT $1, ${columns} FROM ${table} WHERE org_id = $2`,
        [orgId, DEMO_ORG_ID],
      );
    }
    await db.query("COMMIT");
    return "copied";
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}
