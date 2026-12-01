// The production data tools: list_orders (a page at a time), get_sales_summary
// (totals that fit in a model's context) and create_order (one transaction).
//
// Same rules as src/sales/sales.ts: fixed SQL we wrote, every value a $n
// parameter, $1 always the caller's company, and every call inside
// forTenant, so row-level security filters by that company a second time.
import { forTenant, type TenantRoute, type TenantTx } from "../platform/db";
import { recordOrderEvents } from "./events";
import { questionRows, type Row, type SummaryQuery } from "./sales";

// ------------------------------------------------------------ list_orders ---

export interface ListOrdersInput {
  from?: string; // YYYY-MM-DD, inclusive
  to?: string; // YYYY-MM-DD, inclusive
  customer?: string; // part of a name, or an exact email
  product?: string; // part of a name, or an exact SKU
  limit: number;
  cursor?: string;
}

export interface OrderRow {
  order_number: string;
  order_date: string;
  customer: string;
  city: string;
  lines: number;
  units: number;
  total: number;
  // Step 16: free text a person typed, or null. Shown to the model only
  // fenced as data (src/platform/untrusted.ts).
  delivery_note: string | null;
}

export type ListOrdersResult =
  | { ok: true; orders: OrderRow[]; total_matching: number; next_cursor: string | null }
  | { ok: false; message: string };

// The cursor is where the last page stopped: the last order's date and id
// (newest first, ties broken by id, so no order is skipped or shown twice
// even when many share a date). It is "keyset" paging: the next page starts
// WHERE (date, id) < (last date, last id), which stays fast on page 500,
// unlike OFFSET, which reads and throws away every earlier row.
//
// It also carries a fingerprint of the filters, so a cursor from one search
// can't be used to page a different one by mistake. The company is NOT in
// it and doesn't need to be: the cursor only says where to start, and the
// company always comes from the token (a cursor from another company just
// starts at a point in your own orders).
interface Cursor {
  d: string;
  id: number;
  f: string;
}

async function fingerprint(input: ListOrdersInput): Promise<string> {
  const text = JSON.stringify([input.from ?? null, input.to ?? null, input.customer ?? null, input.product ?? null]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest).slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const encodeCursor = (cursor: Cursor) => btoa(JSON.stringify(cursor)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function decodeCursor(text: string): Cursor | null {
  try {
    const value = JSON.parse(atob(text.replace(/-/g, "+").replace(/_/g, "/"))) as Partial<Cursor>;
    if (typeof value.d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.d) && Number.isInteger(value.id) && typeof value.f === "string") {
      return value as Cursor;
    }
  } catch {
    // fall through: not a cursor we made
  }
  return null;
}

// "%" and "_" mean "anything" in ILIKE. A customer called "100%_Fresh" must
// match itself, so they are escaped before the value is wrapped in %...%.
const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// The filters, shared by the page query and the count. $1 company,
// $2 from, $3 to, $4 customer (exact email), $5 customer (name pattern),
// $6 product (exact SKU), $7 product (name pattern).
const ORDER_FILTERS = `
       o.org_id = $1
   AND ($2::date IS NULL OR o.order_date >= $2::date)
   AND ($3::date IS NULL OR o.order_date <= $3::date)
   AND ($4::text IS NULL OR cu.email = lower($4) OR cu.name ILIKE $5)
   AND ($6::text IS NULL OR EXISTS (
         SELECT 1 FROM order_items fi JOIN products p USING (org_id, product_id)
          WHERE fi.org_id = $1 AND fi.order_id = o.order_id AND (p.sku = upper($6) OR p.name ILIKE $7)))`;

export async function listOrders(tenant: TenantRoute, input: ListOrdersInput): Promise<ListOrdersResult> {
  const f = await fingerprint(input);
  let after: Cursor | null = null;
  if (input.cursor) {
    after = decodeCursor(input.cursor);
    if (!after) return { ok: false, message: "That cursor isn't one this tool gave out. Call list_orders again without a cursor to start from the newest order." };
    if (after.f !== f) {
      return {
        ok: false,
        message: "That cursor belongs to a search with different filters. Repeat the call with the same from, to, customer and product as the call that returned it, or drop the cursor to start over.",
      };
    }
  }
  const filters = [
    tenant.orgId,
    input.from ?? null,
    input.to ?? null,
    input.customer ?? null,
    input.customer ? likePattern(input.customer) : null,
    input.product ?? null,
    input.product ? likePattern(input.product) : null,
  ];
  return forTenant(tenant, "read", async (db) => {
    const rows = await db.query<OrderRow & { order_id: number }>(
      `SELECT o.order_id, o.order_number, to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
              cu.name AS customer, cu.city, o.delivery_note,
              count(*)::int AS lines, sum(i.quantity)::int AS units,
              round(sum(i.quantity * i.unit_price), 2)::float8 AS total
         FROM orders o
         JOIN customers cu USING (org_id, customer_id)
         JOIN order_items i USING (org_id, order_id)
        WHERE ${ORDER_FILTERS}
          AND ($8::date IS NULL OR (o.order_date, o.order_id) < ($8::date, $9::int))
        GROUP BY o.order_id, o.order_number, o.order_date, cu.name, cu.city, o.delivery_note
        ORDER BY o.order_date DESC, o.order_id DESC
        LIMIT $10`,
      [...filters, after?.d ?? null, after?.id ?? null, input.limit + 1],
    );
    const [count] = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM orders o JOIN customers cu USING (org_id, customer_id) WHERE ${ORDER_FILTERS}`,
      filters,
    );
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      ok: true,
      // order_id is our internal key; the model and the user know orders by number.
      orders: page.map(({ order_id: _id, ...order }) => order),
      total_matching: count?.n ?? 0,
      next_cursor: rows.length > input.limit && last ? encodeCursor({ d: last.order_date, id: last.order_id, f }) : null,
    };
  });
}

// ------------------------------------------------------- get_sales_summary --

export const SUMMARY_GROUPS = ["month", "product", "customer"] as const;
export type SummaryGroup = (typeof SUMMARY_GROUPS)[number];

// The grouped totals are the same queries answer_business_question uses, so
// the two tools can never disagree about a number.
const GROUP_QUESTION: Record<SummaryGroup, SummaryQuery> = {
  month: "monthly_revenue",
  product: "top_products",
  customer: "best_customers",
};

export interface SummaryResult {
  totals: { orders: number; revenue: number; average_order_value: number; first_order: string | null; last_order: string | null };
  groups: Row[];
  truncated: boolean;
}

export async function salesSummary(
  tenant: TenantRoute,
  input: { group_by: SummaryGroup; from?: string; to?: string; limit: number },
): Promise<SummaryResult> {
  return forTenant(tenant, "read", async (db) => {
    const grouped = await questionRows(db, { question: GROUP_QUESTION[input.group_by], from: input.from, to: input.to, limit: input.limit });
    const overall = await questionRows(db, { question: "average_order_value", from: input.from, to: input.to, limit: 1 });
    const t = overall.rows[0] ?? {};
    return {
      totals: {
        orders: Number(t.orders ?? 0),
        revenue: Number(t.revenue ?? 0),
        average_order_value: Number(t.average_order_value ?? 0),
        first_order: (t.first_order as string | null) ?? null,
        last_order: (t.last_order as string | null) ?? null,
      },
      groups: grouped.rows,
      truncated: grouped.truncated,
    };
  });
}

// ------------------------------------------------------------ prepare_order --

// What the order form (Step 09) needs to fill its two dropdowns: the caller's
// company's customers and products. Read-only, under forTenant like every
// other query, so the form can only ever offer this company's records.
// The cap keeps the result small enough for a chat; a company with more
// gets the first ones by name and a flag (the form then says to type in chat).
export const FORM_OPTION_LIMIT = 200;

export interface OrderFormOptions {
  customers: { email: string; name: string; city: string }[];
  products: { sku: string; name: string; list_price: number }[];
  truncated: boolean;
}

// The form, pre-filled with what the model already knows (Muhammad's idea,
// DISCUSSION.md): the person reviews it, fixes anything, and presses Record.
// The model's guesses are matched ONLY against this company's own lists
// (options), so a pre-filled form can't name another company's customer or
// product; anything that doesn't match is left empty with a note saying why.
export interface OrderDraft {
  customer_email: string | null;
  items: { sku: string; quantity: number }[];
  notes: string[];
}

export function draftOrder(
  options: Pick<OrderFormOptions, "customers" | "products">,
  input: { customer?: string; items?: { sku: string; quantity: number }[] },
): OrderDraft {
  const notes: string[] = [];
  let customer_email: string | null = null;
  if (input.customer) {
    const wanted = input.customer.trim().toLowerCase();
    const byEmail = options.customers.find((c) => c.email === wanted);
    const byName = options.customers.filter((c) => c.name.toLowerCase().includes(wanted));
    if (byEmail) customer_email = byEmail.email;
    else if (byName.length === 1) customer_email = byName[0]!.email;
    else if (byName.length > 1) notes.push(`Several customers match "${input.customer}"; pick one.`);
    else notes.push(`No customer matches "${input.customer}"; pick one from the list.`);
  }
  const known = new Set(options.products.map((p) => p.sku));
  const quantities = new Map<string, number>();
  for (const item of input.items ?? []) {
    const sku = item.sku.trim().toUpperCase();
    if (!known.has(sku)) {
      notes.push(`${sku} is not in your catalog; pick the product from the list.`);
      continue;
    }
    // The same SKU twice becomes one line, as create_order requires.
    quantities.set(sku, (quantities.get(sku) ?? 0) + item.quantity);
  }
  const items = [...quantities].map(([sku, quantity]) => ({ sku, quantity }));
  return { customer_email, items, notes };
}

export async function orderFormOptions(tenant: TenantRoute): Promise<OrderFormOptions> {
  return forTenant(tenant, "read", async (db) => {
    const customers = await db.query<{ email: string; name: string; city: string }>(
      "SELECT email, name, city FROM customers WHERE org_id = $1 ORDER BY name, email LIMIT $2",
      [db.orgId, FORM_OPTION_LIMIT + 1],
    );
    const products = await db.query<{ sku: string; name: string; list_price: number }>(
      "SELECT sku, name, list_price::float8 AS list_price FROM products WHERE org_id = $1 ORDER BY name, sku LIMIT $2",
      [db.orgId, FORM_OPTION_LIMIT + 1],
    );
    return {
      customers: customers.slice(0, FORM_OPTION_LIMIT),
      products: products.slice(0, FORM_OPTION_LIMIT),
      truncated: customers.length > FORM_OPTION_LIMIT || products.length > FORM_OPTION_LIMIT,
    };
  });
}

// ------------------------------------------------------------ create_order --

export interface CreateOrderInput {
  customer_email: string;
  order_date: string;
  items: { sku: string; quantity: number }[];
  allow_duplicate: boolean;
  delivery_note?: string;
}

export interface CreatedOrder {
  order_number: string;
  order_date: string;
  customer: string;
  city: string;
  lines: { sku: string; name: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
  delivery_note: string | null;
  duplicate: boolean;
}

// eventIds: the events this order caused (step 15), written in the order's
// own transaction; the caller hands them to the delivery queue after commit.
export type CreateOrderResult = { ok: true; order: CreatedOrder; eventIds: string[] } | { ok: false; message: string };

// A model that retries after a timeout would otherwise record the same
// order twice. An identical order (same customer, date and lines) recorded
// in this window is returned instead of a new one.
const DUPLICATE_WINDOW = "10 minutes";

// Thrown inside the transaction to roll it back with a message for the
// model. Anything else that throws is a real failure.
class Refused extends Error {}

export async function createOrder(tenant: TenantRoute, userId: string, input: CreateOrderInput): Promise<CreateOrderResult> {
  try {
    const { order, eventIds } = await forTenant(tenant, "write", (db) => insertOrder(db, userId, input));
    return { ok: true, order, eventIds };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, message: error.message };
    throw error;
  }
}

async function insertOrder(db: TenantTx, userId: string, input: CreateOrderInput): Promise<{ order: CreatedOrder; eventIds: string[] }> {
  // One create_order at a time per company, until this transaction ends.
  // That makes "next order number" and the duplicate check safe when two
  // calls arrive together. A transaction-level lock: Hyperdrive supports
  // these (it does not support session-level advisory locks).
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('create_order:' || $1, 0))", [db.orgId]);

  const email = input.customer_email.trim().toLowerCase();
  const [customer] = await db.query<{ customer_id: number; name: string; city: string }>(
    "SELECT customer_id, name, city FROM customers WHERE org_id = $1 AND email = $2",
    [db.orgId, email],
  );
  // The same words whether the email is unknown everywhere or belongs to
  // another company's customer (book lesson 19.10, gap 2): the reply must
  // not tell a caller that some other company has this customer.
  if (!customer) {
    throw new Refused(
      `No customer with the email ${email} in your company. Check the spelling, or ask the user for the customer's email; list_orders can search past orders by customer name.`,
    );
  }

  const skus = input.items.map((item) => item.sku.trim().toUpperCase());
  const products = await db.query<{ product_id: number; sku: string; name: string; list_price: number }>(
    "SELECT product_id, sku, name, list_price::float8 AS list_price FROM products WHERE org_id = $1 AND sku = ANY($2::text[])",
    [db.orgId, skus],
  );
  const bySku = new Map(products.map((p) => [p.sku, p]));
  const missing = skus.filter((sku) => !bySku.has(sku));
  if (missing.length) {
    throw new Refused(
      `These SKUs are not in your company's catalog: ${missing.join(", ")}. Nothing was recorded. Ask the user to check them; get_sales_summary with group_by product lists the SKUs that have sold.`,
    );
  }

  // Lines as (product, quantity), sorted, so "the same order" has one form.
  const lines = input.items
    .map((item) => ({ product_id: bySku.get(item.sku.trim().toUpperCase())!.product_id, quantity: item.quantity }))
    .sort((a, b) => a.product_id - b.product_id);

  if (!input.allow_duplicate) {
    const [existing] = await db.query<{ order_id: number }>(
      `SELECT o.order_id FROM orders o
        WHERE o.org_id = $1 AND o.customer_id = $2 AND o.order_date = $3::date
          AND o.created_at > now() - $5::interval
          AND (SELECT jsonb_agg(jsonb_build_object('product_id', i.product_id, 'quantity', i.quantity) ORDER BY i.product_id)
                 FROM order_items i WHERE i.org_id = $1 AND i.order_id = o.order_id) = $4::jsonb
        ORDER BY o.created_at DESC LIMIT 1`,
      [db.orgId, customer.customer_id, input.order_date, JSON.stringify(lines), DUPLICATE_WINDOW],
    );
    // The same order again: no new order, so no new event either.
    if (existing) return { order: { ...(await readOrder(db, existing.order_id)), duplicate: true }, eventIds: [] };
  }

  // Order numbers go on from the company's highest one: SO-1171 after SO-1170.
  const [next] = await db.query<{ order_number: string }>(
    `SELECT 'SO-' || (coalesce(max(substring(order_number FROM 4)::bigint), 1000) + 1) AS order_number
       FROM orders WHERE org_id = $1`,
    [db.orgId],
  );
  const [order] = await db.query<{ order_id: number }>(
    `INSERT INTO orders (org_id, order_number, customer_id, order_date, created_by, delivery_note)
     VALUES ($1, $2, $3, $4::date, $5, $6) RETURNING order_id`,
    [db.orgId, next!.order_number, customer.customer_id, input.order_date, userId, input.delivery_note ?? null],
  );
  // unit_price is COPIED from today's list price, as step 5 designed: the
  // order keeps the price it was sold at, even when the catalog changes.
  await db.query(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, $2, p.product_id, x.quantity, p.list_price
       FROM jsonb_to_recordset($3::jsonb) AS x (product_id integer, quantity integer)
       JOIN products p ON p.org_id = $1 AND p.product_id = x.product_id`,
    [db.orgId, order!.order_id, JSON.stringify(lines)],
  );
  const saved = await readOrder(db, order!.order_id);
  // Step 15: the outbox. The order's events are written HERE, in the same
  // transaction: if anything above or below fails, the order and its
  // events roll back together.
  const eventIds = await recordOrderEvents(db, saved);
  return { order: { ...saved, duplicate: false }, eventIds };
}

// Reads an order back as the tool returns it.
async function readOrder(db: TenantTx, orderId: number): Promise<Omit<CreatedOrder, "duplicate">> {
  const rows = await db.query<{
    order_number: string;
    order_date: string;
    customer: string;
    city: string;
    sku: string;
    name: string;
    quantity: number;
    unit_price: number;
    delivery_note: string | null;
  }>(
    `SELECT o.order_number, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, cu.name AS customer, cu.city, o.delivery_note,
            p.sku, p.name, i.quantity, i.unit_price::float8 AS unit_price
       FROM orders o
       JOIN customers cu USING (org_id, customer_id)
       JOIN order_items i USING (org_id, order_id)
       JOIN products p USING (org_id, product_id)
      WHERE o.org_id = $1 AND o.order_id = $2
      ORDER BY p.sku`,
    [db.orgId, orderId],
  );
  const first = rows[0]!;
  const lines = rows.map((r) => ({
    sku: r.sku,
    name: r.name,
    quantity: r.quantity,
    unit_price: r.unit_price,
    line_total: Math.round(r.quantity * r.unit_price * 100) / 100,
  }));
  return {
    order_number: first.order_number,
    order_date: first.order_date,
    customer: first.customer,
    city: first.city,
    lines,
    total: Math.round(lines.reduce((sum, l) => sum + l.line_total, 0) * 100) / 100,
    delivery_note: first.delivery_note,
  };
}

// -------------------------------------------------------- draft lookups ---
// Step 11: the draft tools check names and SKUs against this company's own
// customers and products before anything goes into the draft, so a draft can
// never hold a product the company doesn't sell. Unlike the form's lists
// (orderFormOptions, capped at 200), this looks up exactly what was asked.

export interface DraftCustomer {
  email: string;
  name: string;
  city: string;
}

export type CustomerMatch = { ok: true; customer: DraftCustomer } | { ok: false; message: string };

// An exact email, or one customer whose name contains the words.
export async function findCustomer(tenant: TenantRoute, wanted: string): Promise<CustomerMatch> {
  const text = wanted.trim().toLowerCase();
  const rows = await forTenant(tenant, "read", (db) =>
    db.query<DraftCustomer>(
      `SELECT email, name, city FROM customers
        WHERE org_id = $1 AND (email = $2 OR lower(name) LIKE '%' || $3 || '%')
        ORDER BY (email = $2) DESC, name LIMIT 6`,
      [db.orgId, text, text.replace(/[\\%_]/g, (c) => `\\${c}`)],
    ),
  );
  const exact = rows.find((r) => r.email === text);
  if (exact) return { ok: true, customer: exact };
  if (rows.length === 1) return { ok: true, customer: rows[0]! };
  if (rows.length === 0) return { ok: false, message: `No customer in your company matches "${wanted}". Ask the user for the customer's email or full name.` };
  return {
    ok: false,
    message: `Several customers match "${wanted}": ${rows.slice(0, 5).map((r) => `${r.name} (${r.email})`).join(", ")}. Ask the user which one, then pass the email.`,
  };
}

// Today's catalog entry for each SKU asked about; unknown SKUs are left out.
export async function catalogEntries(tenant: TenantRoute, skus: string[]): Promise<Map<string, { sku: string; name: string; list_price: number }>> {
  if (skus.length === 0) return new Map();
  const rows = await forTenant(tenant, "read", (db) =>
    db.query<{ sku: string; name: string; list_price: number }>(
      "SELECT sku, name, list_price::float8 AS list_price FROM products WHERE org_id = $1 AND sku = ANY($2::text[])",
      [db.orgId, skus],
    ),
  );
  return new Map(rows.map((r) => [r.sku, r]));
}
