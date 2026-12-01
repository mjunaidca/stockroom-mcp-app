// The demo company that owns the sample data the migrations load. It is not a
// real Better Auth organization, so nobody can sign in to it; db/seed.ts copies
// its rows into a real company so a signed-in account can see them.
export const DEMO_ORG_ID = "demo-company";

// Anything with a query(sql, params) method: a node-postgres Client in Node
// (db/seed.ts) or in the Workers runtime (the tests).
export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[]; rowCount: number | null }>;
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

// Copies the demo company's sample data into another company. Refuses if
// that company already has sales data, so running it twice can never double
// the numbers.
//
// Since step 06, row-level security is forced on every table, even for the
// owner role this runs as, so a transaction sees ONE company: the one named
// by set_config. So the copy is two transactions: read the demo company's
// rows, then write them as the target company. (Locally you are a superuser
// and skip RLS anyway; on Neon, neondb_owner may not.)
export async function copyDemoInto(db: Queryable, orgId: string): Promise<"copied" | "already has data"> {
  if (orgId === DEMO_ORG_ID) throw new Error("Pick a real company, not the demo company itself.");
  const asCompany = (id: string) => db.query("SELECT set_config('app.tenant_id', $1, true)", [id]);

  // 1. Read, as the demo company.
  const copies: { table: string; columns: string; rows: unknown }[] = [];
  await db.query("BEGIN READ ONLY");
  try {
    await asCompany(DEMO_ORG_ID);
    for (const [table, columns] of TABLES) {
      const { rows } = await db.query(`SELECT coalesce(json_agg(t), '[]') AS rows FROM (SELECT ${columns} FROM ${table} WHERE org_id = $1) t`, [DEMO_ORG_ID]);
      copies.push({ table, columns, rows: (rows[0] as { rows: unknown }).rows });
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }

  // 2. Write, as the target company, all or nothing.
  await db.query("BEGIN");
  try {
    await asCompany(orgId);
    const existing = await db.query("SELECT 1 FROM orders WHERE org_id = $1 LIMIT 1", [orgId]);
    if (existing.rowCount) {
      await db.query("ROLLBACK");
      return "already has data";
    }
    for (const { table, columns, rows } of copies) {
      // json_populate_recordset turns the JSON rows back into typed rows of
      // the same table, so one statement inserts the whole table.
      await db.query(
        `INSERT INTO ${table} (org_id, ${columns}) SELECT $1, ${columns} FROM json_populate_recordset(null::${table}, $2::json)`,
        [orgId, JSON.stringify(rows)],
      );
    }
    await db.query("COMMIT");
    return "copied";
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}
