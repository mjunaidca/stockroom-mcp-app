// Step 18: plants one MARKER customer in a company, so a live answer shows
// which company AND which database it came from. Both staging companies got
// the same demo data, so "best customer: Lahore Fresh" looks identical in
// each; a marker only one company has (and that becomes its best customer)
// makes isolation visible on screen.
//
//   npm run db:marker:staging -- <company-id> "<customer name>" <order number> [--db indus]
//
// One customer, one large order dated today. Refuses if the order number
// already exists, so running it twice changes nothing. Staging and local
// only: never production, whose companies are real.
import pg from "pg";
import { pickTarget } from "./targets.ts";

const [orgId, name, orderNumber] = process.argv.slice(2).filter((a, i, all) => !a.startsWith("--") && all[i - 1] !== "--db");
if (!orgId || !name || !orderNumber) throw new Error('usage: npm run db:marker:staging -- <company-id> "<customer name>" SO-<n> [--db indus]');
const target = pickTarget();
// Codex review (step 18): only staging (through npm run db:marker:staging,
// which sets STOCKROOM_ENV and drops any exported database address) or a
// database on this computer. Never production, whose companies are real.
const local = ["localhost", "127.0.0.1", "::1"].includes(new URL(target.url).hostname);
if (process.env.STOCKROOM_ENV !== "staging" && !local) throw new Error("db/marker.ts runs only on staging (npm run db:marker:staging) or a local database.");
const client = new pg.Client({ connectionString: target.url });
await client.connect();
try {
  await client.query("BEGIN");
  // Row-level security is forced even for the owner: name the company first.
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  const exists = await client.query("SELECT 1 FROM orders WHERE org_id = $1 AND order_number = $2", [orgId, orderNumber]);
  if (exists.rowCount) {
    console.log(`[${target.name}] ${orgId}: ${orderNumber} already there, nothing to do`);
  } else {
    const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, ".").replace(/^\.|\.$/g, "")}@marker.test`;
    const { rows: [c] } = await client.query<{ customer_id: number }>(
      "INSERT INTO customers (org_id, email, name, city) VALUES ($1, $2, $3, 'Karachi') RETURNING customer_id",
      [orgId, email, name],
    );
    const { rows: [o] } = await client.query<{ order_id: number }>(
      "INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ($1, $2, $3, current_date) RETURNING order_id",
      [orgId, orderNumber, c!.customer_id],
    );
    // 500 of the company's most expensive product: big enough to top the year.
    await client.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, $2, product_id, 500, list_price FROM products WHERE org_id = $1 ORDER BY list_price DESC LIMIT 1`,
      [orgId, o!.order_id],
    );
    console.log(`[${target.name}] ${orgId}: planted ${name} with ${orderNumber}`);
  }
  await client.query("COMMIT");
} finally {
  await client.end();
}
