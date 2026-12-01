// The sales tools' queries. Every query here is fixed SQL that we wrote and
// reviewed; the model only picks WHICH query and fills typed parameters
// ($1, $2, ...). Postgres receives the values separately from the SQL text,
// so a value can never change what the query does (no SQL injection), and
// the model can never run a query we didn't write.
//
// $1 is always the caller's company (org_id). It comes from the verified
// token through forTenant, never from tool input. Row-level security (0006) filters
// by the same company again, so the WHERE org_id = $1 below is the first of two guards.
import { forTenant, type TenantRoute, type TenantTx } from "../platform/db";

// ---------------------------------------------------------------- schema ----

// The tables describe_schema talks about, in the order a person would read
// them. A fixed list, so internal tables (schema_migrations, the 1NF and 2NF
// working tables) never show up by accident.
export const SALES_TABLES = ["categories", "products", "customers", "orders", "order_items"] as const;
const STAGING_TABLES = ["flat_sales"] as const;

export interface TableDescription {
  table: string;
  purpose: string;
  rowsForYourCompany: number;
  columns: { name: string; type: string; nullable: boolean }[];
  primaryKey: string;
  foreignKeys: string[];
  uniqueKeys: string[];
  checks: string[];
}

const PURPOSE: Record<string, string> = {
  categories: "Product categories, each with the buyer who manages it.",
  products: "The catalog: one row per SKU, with its category and today's list price.",
  customers: "The shops that buy from the company: one row per customer email, with name and city.",
  orders: "One row per sales order: which customer, on which date.",
  order_items:
    "The lines of each order: product, quantity and the unit_price actually charged (kept on purpose, because list prices change).",
  "staging.flat_sales":
    "The raw spreadsheet as it was imported: one row per order line, every customer and product detail repeated, all text. A few rows hold two products in one cell (\"A; B\"), so it has fewer rows than order_items, which has one row per product. Kept only to compare against the normalized design.",
};

export async function describeSchema(tenant: TenantRoute, includeStaging: boolean): Promise<TableDescription[]> {
  return forTenant(tenant, "read", async (db) => {
    const wanted = [
      ...SALES_TABLES.map((table) => ({ schema: "public", table })),
      ...(includeStaging ? STAGING_TABLES.map((table) => ({ schema: "staging", table })) : []),
    ];
    const names = wanted.map((w) => `${w.schema}.${w.table}`);

    const columns = await db.query<{ tbl: string; name: string; type: string; nullable: boolean }>(
      `SELECT table_schema || '.' || table_name AS tbl, column_name AS name, data_type AS type,
              is_nullable = 'YES' AS nullable
         FROM information_schema.columns
        WHERE table_schema || '.' || table_name = ANY($1)
        ORDER BY table_schema, table_name, ordinal_position`,
      [names],
    );
    // contype: p = primary key, f = foreign key, u = unique, c = check.
    const constraints = await db.query<{ tbl: string; kind: string; definition: string }>(
      `SELECT n.nspname || '.' || r.relname AS tbl, c.contype AS kind, pg_get_constraintdef(c.oid) AS definition
         FROM pg_constraint c
         JOIN pg_class r ON r.oid = c.conrelid
         JOIN pg_namespace n ON n.oid = r.relnamespace
        WHERE n.nspname || '.' || r.relname = ANY($1) AND c.contype IN ('p', 'f', 'u', 'c')
        ORDER BY c.conname`,
      [names],
    );
    const counts = await countRows(db, wanted);

    return wanted.map(({ schema, table }) => {
      const full = `${schema}.${table}`;
      const label = schema === "public" ? table : full;
      const own = constraints.filter((c) => c.tbl === full);
      const of = (kind: string) => own.filter((c) => c.kind === kind).map((c) => c.definition);
      return {
        table: label,
        purpose: PURPOSE[label] ?? "",
        rowsForYourCompany: counts.get(full) ?? 0,
        columns: columns.filter((c) => c.tbl === full).map(({ name, type, nullable }) => ({ name, type, nullable })),
        primaryKey: of("p")[0] ?? "",
        foreignKeys: of("f"),
        uniqueKeys: of("u"),
        checks: of("c"),
      };
    });
  });
}

// Table names can't be query parameters, so they come only from the fixed
// lists above, never from input.
async function countRows(db: TenantTx, tables: { schema: string; table: string }[]) {
  const sql = tables
    .map(({ schema, table }) => `SELECT '${schema}.${table}' AS tbl, count(*)::int AS n FROM ${schema}.${table} WHERE org_id = $1`)
    .join(" UNION ALL ");
  const rows = await db.query<{ tbl: string; n: number }>(sql, [db.orgId]);
  return new Map(rows.map((row) => [row.tbl, row.n]));
}

// ------------------------------------------------------- business questions --

// The questions answer_business_question offers. Step 10 (Muhammad's pick
// P1): monthly_revenue, top_products and best_customers left this list.
// get_sales_summary runs exactly those three queries (below, as
// SUMMARY_QUERIES) and adds totals and the chart, so offering them here too
// gave the model two tools with the same answer: one question, one tool.
export const QUESTIONS = [
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "repeat_customers",
  "lapsed_customers",
  "unsold_products",
  "price_changes",
] as const;
export type Question = (typeof QUESTIONS)[number];

// Only get_sales_summary runs these (src/sales/orders.ts).
export const SUMMARY_QUERIES = ["monthly_revenue", "top_products", "best_customers"] as const;
export type SummaryQuery = (typeof SUMMARY_QUERIES)[number];

export interface QuestionInput {
  question: Question | SummaryQuery;
  from?: string; // ISO date, inclusive
  to?: string; // ISO date, inclusive
  limit: number;
}

export type Row = Record<string, string | number | null>;

interface QuestionSpec {
  // What the answer is, in one line, for the model and the reader.
  about: string;
  // $1 org_id, $2 from (or null), $3 to (or null), $4 limit.
  sql: string;
}

// Revenue is quantity times the unit_price charged on the order, never
// today's list price, so past months don't change when prices do.
// Amounts are in PKR, rounded to 2 decimals and returned as numbers.
const inRange = "($2::date IS NULL OR o.order_date >= $2::date) AND ($3::date IS NULL OR o.order_date <= $3::date)";

const SPECS: Record<Question | SummaryQuery, QuestionSpec> = {
  monthly_revenue: {
    about: "Revenue, order count and units per calendar month (PKR); months with no sales show 0.",
    // Review fix (step 20, a bug since step 19): every month of the range is
    // listed, sales or not (generate_series), so a finished month with no
    // sales is a 0, never missing (the projection treated a missing month as
    // not finished). The range ends at this month at the latest, and the
    // limit keeps the NEWEST months (it used to keep the oldest).
    sql: `WITH agg AS (
            SELECT date_trunc('month', o.order_date)::date AS m,
                   count(DISTINCT o.order_id)::int AS orders,
                   sum(i.quantity)::int AS units,
                   sum(i.quantity * i.unit_price) AS revenue
              FROM orders o JOIN order_items i USING (org_id, order_id)
             WHERE o.org_id = $1 AND ${inRange}
             GROUP BY 1
          ), bounds AS (
            SELECT COALESCE(date_trunc('month', $2::date)::date, min(m)) AS lo,
                   LEAST(COALESCE(date_trunc('month', $3::date)::date, max(m)), date_trunc('month', current_date)::date) AS hi
              FROM agg
          ), months AS (
            SELECT generate_series(lo, hi, interval '1 month')::date AS m FROM bounds WHERE lo IS NOT NULL AND lo <= hi
          )
          SELECT month, orders, units, revenue FROM (
            SELECT to_char(months.m, 'YYYY-MM') AS month,
                   COALESCE(agg.orders, 0)::int AS orders,
                   COALESCE(agg.units, 0)::int AS units,
                   COALESCE(round(agg.revenue, 2), 0)::float8 AS revenue
              FROM months LEFT JOIN agg USING (m)
             ORDER BY months.m DESC LIMIT $4
          ) newest ORDER BY month`,
  },
  top_products: {
    about: "Products ranked by revenue, with units sold (PKR).",
    sql: `SELECT p.sku, p.name, c.name AS category,
                 sum(i.quantity)::int AS units,
                 round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
            FROM order_items i
            JOIN orders o USING (org_id, order_id)
            JOIN products p USING (org_id, product_id)
            JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
           WHERE i.org_id = $1 AND ${inRange}
           GROUP BY p.sku, p.name, c.name ORDER BY revenue DESC, p.sku LIMIT $4`,
  },
  best_customers: {
    about: "Customers ranked by revenue, with their city, email, order count and last order date (PKR).",
    // Step 19: the email is the customer's key, so a dashboard bar can open
    // exactly that customer's orders (names are not unique).
    sql: `SELECT cu.name AS customer, cu.city, cu.email,
                 count(DISTINCT o.order_id)::int AS orders,
                 to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order,
                 round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
            FROM orders o
            JOIN customers cu USING (org_id, customer_id)
            JOIN order_items i USING (org_id, order_id)
           WHERE o.org_id = $1 AND ${inRange}
           GROUP BY cu.customer_id, cu.name, cu.city, cu.email ORDER BY revenue DESC, cu.name LIMIT $4`,
  },
  revenue_by_category: {
    about: "Revenue per product category, with the category's buyer and its share of the total (PKR, percent).",
    sql: `SELECT c.name AS category, c.buyer,
                 round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue,
                 round(100 * sum(i.quantity * i.unit_price) / sum(sum(i.quantity * i.unit_price)) OVER (), 1)::float8 AS share_percent
            FROM order_items i
            JOIN orders o USING (org_id, order_id)
            JOIN products p USING (org_id, product_id)
            JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
           WHERE i.org_id = $1 AND ${inRange}
           GROUP BY c.category_id, c.name, c.buyer ORDER BY revenue DESC LIMIT $4`,
  },
  revenue_by_city: {
    about: "Revenue and customer count per customer city (PKR).",
    sql: `SELECT cu.city,
                 count(DISTINCT cu.customer_id)::int AS customers,
                 count(DISTINCT o.order_id)::int AS orders,
                 round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
            FROM orders o
            JOIN customers cu USING (org_id, customer_id)
            JOIN order_items i USING (org_id, order_id)
           WHERE o.org_id = $1 AND ${inRange}
           GROUP BY cu.city ORDER BY revenue DESC LIMIT $4`,
  },
  average_order_value: {
    about: "Number of orders, total revenue and average order value over the period (PKR).",
    sql: `SELECT count(*)::int AS orders,
                 coalesce(round(sum(total), 2), 0)::float8 AS revenue,
                 coalesce(round(avg(total), 2), 0)::float8 AS average_order_value,
                 to_char(min(order_date), 'YYYY-MM-DD') AS first_order,
                 to_char(max(order_date), 'YYYY-MM-DD') AS last_order
            FROM (SELECT o.order_id, o.order_date, sum(i.quantity * i.unit_price) AS total
                    FROM orders o JOIN order_items i USING (org_id, order_id)
                   WHERE o.org_id = $1 AND ${inRange}
                   GROUP BY o.order_id, o.order_date) AS per_order
           LIMIT $4`,
  },
  repeat_customers: {
    about: "Customers by how many orders they placed in the period, most orders first; one-time buyers show orders = 1.",
    sql: `SELECT cu.name AS customer, cu.city,
                 count(*)::int AS orders,
                 to_char(min(o.order_date), 'YYYY-MM-DD') AS first_order,
                 to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order
            FROM orders o JOIN customers cu USING (org_id, customer_id)
           WHERE o.org_id = $1 AND ${inRange}
           GROUP BY cu.customer_id, cu.name, cu.city ORDER BY orders DESC, cu.name LIMIT $4`,
  },
  lapsed_customers: {
    about:
      "Customers whose last order is more than 60 days before the 'to' date (default: today), longest gap first. 'from' is ignored.",
    sql: `SELECT cu.name AS customer, cu.city, cu.email,
                 to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order,
                 (coalesce($3::date, current_date) - max(o.order_date))::int AS days_since_last_order
            FROM customers cu JOIN orders o USING (org_id, customer_id)
           WHERE cu.org_id = $1 AND o.order_date <= coalesce($3::date, current_date)
             -- 'from' ($2) doesn't apply here; naming its type keeps Postgres
             -- from rejecting a parameter the query never uses.
             AND $2::date IS NOT DISTINCT FROM $2::date
           GROUP BY cu.customer_id, cu.name, cu.city, cu.email
          HAVING max(o.order_date) < coalesce($3::date, current_date) - 60
           ORDER BY days_since_last_order DESC LIMIT $4`,
  },
  unsold_products: {
    about: "Products in the catalog with no sales in the period, with their list price (PKR).",
    sql: `SELECT p.sku, p.name, c.name AS category, p.list_price::float8 AS list_price
            FROM products p
            JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
           WHERE p.org_id = $1
             AND NOT EXISTS (SELECT 1 FROM order_items i JOIN orders o USING (org_id, order_id)
                              WHERE i.org_id = p.org_id AND i.product_id = p.product_id AND ${inRange})
           ORDER BY p.sku LIMIT $4`,
  },
  price_changes: {
    about:
      "Products sold at more than one unit price in the period: lowest and highest price charged, and today's list price (PKR). Shows why order lines keep their own price.",
    sql: `SELECT p.sku, p.name,
                 min(i.unit_price)::float8 AS lowest_price_charged,
                 max(i.unit_price)::float8 AS highest_price_charged,
                 p.list_price::float8 AS list_price_today,
                 to_char(min(o.order_date) FILTER (WHERE i.unit_price = p.list_price), 'YYYY-MM-DD') AS first_sold_at_list_price
            FROM order_items i
            JOIN orders o USING (org_id, order_id)
            JOIN products p USING (org_id, product_id)
           WHERE i.org_id = $1 AND ${inRange}
           GROUP BY p.product_id, p.sku, p.name, p.list_price
          HAVING min(i.unit_price) <> max(i.unit_price)
           ORDER BY p.sku LIMIT $4`,
  },
};

export function aboutQuestion(question: Question): string {
  return SPECS[question].about;
}

// Runs one question inside a transaction someone else opened, so
// get_sales_summary can reuse these queries next to its own totals.
export async function questionRows(db: TenantTx, input: QuestionInput): Promise<{ about: string; rows: Row[]; truncated: boolean }> {
  const spec = SPECS[input.question];
  // Ask for one row more than the limit: if it comes back, the answer was cut.
  const rows = await db.query<Row>(spec.sql, [db.orgId, input.from ?? null, input.to ?? null, input.limit + 1]);
  return { about: spec.about, rows: rows.slice(0, input.limit), truncated: rows.length > input.limit };
}

export async function answerQuestion(tenant: TenantRoute, input: QuestionInput): Promise<{ about: string; rows: Row[]; truncated: boolean }> {
  return forTenant(tenant, "read", (db) => questionRows(db, input));
}

// ------------------------------------------------------- compare designs ----

export const COMPARISONS = ["customer_details", "product_names", "category_buyers", "revenue_by_product"] as const;
export type Comparison = (typeof COMPARISONS)[number];

export interface ComparisonResult {
  comparison: Comparison;
  finding: string;
  flat: Row[];
  normalized: Row[];
}

// A cap on rows per side, so a big company's comparison stays small.
const COMPARE_LIMIT = 25;

export async function compareDesigns(tenant: TenantRoute, comparison: Comparison): Promise<ComparisonResult> {
  return forTenant(tenant, "read", async (db) => {
    const run = (sql: string) => db.query<Row>(sql, [db.orgId, COMPARE_LIMIT]);
    switch (comparison) {
      case "customer_details": {
        // In the flat file the same email shows up with several names or
        // cities; in customers each email is one row.
        const flat = await run(
          `SELECT lower(trim(customer_email)) AS email,
                  string_agg(DISTINCT customer_name, ' | ') AS names_in_file,
                  string_agg(DISTINCT customer_city, ' | ') AS cities_in_file,
                  count(DISTINCT order_number)::int AS orders
             FROM staging.flat_sales WHERE org_id = $1
            GROUP BY 1
           HAVING count(DISTINCT customer_name) > 1 OR count(DISTINCT customer_city) > 1
            ORDER BY 1 LIMIT $2`,
        );
        const normalized = await run(
          `SELECT c.email, c.name, c.city
             FROM customers c
            WHERE c.org_id = $1
              AND c.email IN (SELECT lower(trim(customer_email)) FROM staging.flat_sales WHERE org_id = $1
                               GROUP BY 1 HAVING count(DISTINCT customer_name) > 1 OR count(DISTINCT customer_city) > 1)
            ORDER BY c.email LIMIT $2`,
        );
        return {
          comparison,
          finding: flat.length
            ? `${flat.length} customer(s) have more than one name or city in the flat file, because those details are retyped on every row (an update anomaly). The customers table stores each customer once, so each has exactly one name and one city.`
            : "No customer has conflicting details in the flat file.",
          flat,
          normalized,
        };
      }
      case "product_names": {
        const flat = await run(
          `SELECT trim(sku) AS sku, string_agg(DISTINCT trim(name), ' | ') AS names_in_file, count(*)::int AS lines
             FROM staging.flat_sales f
            CROSS JOIN LATERAL unnest(string_to_array(f.product_sku, ';'), string_to_array(f.product_name, ';')) AS l (sku, name)
            WHERE f.org_id = $1
            GROUP BY 1 HAVING count(DISTINCT trim(name)) > 1 ORDER BY 1 LIMIT $2`,
        );
        const normalized = await run(
          `SELECT sku, name FROM products WHERE org_id = $1 AND sku IN (
             SELECT trim(sku) FROM staging.flat_sales f
              CROSS JOIN LATERAL unnest(string_to_array(f.product_sku, ';'), string_to_array(f.product_name, ';')) AS l (sku, name)
              WHERE f.org_id = $1 GROUP BY 1 HAVING count(DISTINCT trim(name)) > 1)
            ORDER BY sku LIMIT $2`,
        );
        return {
          comparison,
          finding: flat.length
            ? `${flat.length} product(s) are spelled more than one way in the flat file, so a report grouped by name splits one product into two. In products each SKU has one name.`
            : "Every product has one spelling in the flat file.",
          flat,
          normalized,
        };
      }
      case "category_buyers": {
        const flat = await run(
          `SELECT trim(l.cat) AS category, string_agg(DISTINCT trim(l.buyer), ' | ') AS buyers_in_file, count(*)::int AS lines
             FROM staging.flat_sales f
            CROSS JOIN LATERAL unnest(string_to_array(f.category, ';'), string_to_array(f.category_buyer, ';')) AS l (cat, buyer)
            WHERE f.org_id = $1
            GROUP BY 1 ORDER BY 1 LIMIT $2`,
        );
        const normalized = await run(`SELECT name AS category, buyer FROM categories WHERE org_id = $1 ORDER BY name LIMIT $2`);
        const conflicts = flat.filter((row) => String(row.buyers_in_file).includes("|")).length;
        return {
          comparison,
          finding: conflicts
            ? `${conflicts} category(ies) list more than one buyer in the flat file: when the buyer changed, only new rows got the new name (old rows can't be fixed without rewriting history). In categories the buyer is stored once, so changing it is one update.`
            : "Each category has one buyer in the flat file.",
          flat,
          normalized,
        };
      }
      case "revenue_by_product": {
        // The naive spreadsheet report: group by the name column and multiply
        // the text columns. Rows with two products in a cell can't be turned
        // into numbers, so the report has to skip them.
        const flat = await run(
          `SELECT product_name AS product, round(sum(unit_price::numeric * quantity::integer), 2)::float8 AS revenue
             FROM staging.flat_sales
            WHERE org_id = $1 AND product_sku NOT LIKE '%;%'
            GROUP BY product_name ORDER BY revenue DESC LIMIT $2`,
        );
        const normalized = await run(
          `SELECT p.name AS product, round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
             FROM order_items i JOIN products p USING (org_id, product_id)
            WHERE i.org_id = $1
            GROUP BY p.product_id, p.name ORDER BY revenue DESC LIMIT $2`,
        );
        const [totals] = await db.query<{ flat_total: number; normalized_total: number; skipped_rows: number }>(
          `SELECT (SELECT coalesce(round(sum(unit_price::numeric * quantity::integer), 2), 0)::float8
                     FROM staging.flat_sales WHERE org_id = $1 AND product_sku NOT LIKE '%;%') AS flat_total,
                  (SELECT coalesce(round(sum(quantity * unit_price), 2), 0)::float8
                     FROM order_items WHERE org_id = $1) AS normalized_total,
                  (SELECT count(*)::int FROM staging.flat_sales WHERE org_id = $1 AND product_sku LIKE '%;%') AS skipped_rows`,
          [db.orgId],
        );
        const gap = (totals?.normalized_total ?? 0) - (totals?.flat_total ?? 0);
        return {
          comparison,
          finding:
            `The flat report totals ${totals?.flat_total} PKR and the normalized one ${totals?.normalized_total} PKR, a gap of ${gap.toFixed(2)} PKR. ` +
            `The flat report had to skip ${totals?.skipped_rows} row(s) that hold two products in one cell (a 1NF break), and it splits a product spelled two ways into two lines.`,
          flat,
          normalized,
        };
      }
    }
  });
}
