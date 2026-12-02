// Step 21: finding things by what people call them. A clerk says "the half
// inch PEX elbows" or "PEX-ELB-050"; a manager says "Summit" for "Summit Pipe
// & Fitting". Every tool that takes a product or a supplier goes through
// these, so "not found" and "which one did you mean?" read the same
// everywhere (SPEC.md 5: several matches return candidates).
//
// All queries run inside the caller's forTenant transaction, so row-level
// security limits them to the caller's company, and each also says
// org_id = $1 (two guards).
import type { TenantTx } from "../platform/db";
import { searchTerms } from "./search";

export interface ProductRef {
  productId: number;
  sku: string;
  name: string;
  unit: string;
  stocked: boolean;
}

export interface SupplierRef {
  supplierId: number;
  name: string;
  leadTimeDays: number;
  minOrderValue: number;
  freeFreightOver: number | null;
  paymentTerms: string | null;
  contactEmail: string | null;
}

export type Found<T> = { kind: "one"; item: T } | { kind: "many"; candidates: T[] } | { kind: "none" };

const CANDIDATES = 10;

// LIKE treats % and _ as wildcards; a person's words must be matched as text.
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
export const wordsOf = (query: string) =>
  query
    .toLowerCase()
    .split(/[^\p{L}\p{N}./-]+/u)
    .filter((w) => w.length > 0)
    .slice(0, 8);

const PRODUCT_COLUMNS = `product_id AS "productId", sku, name, unit, stocked`;

// An exact SKU (any letter case) wins; otherwise every term from the
// person's words (./search.ts: sizes, plurals and filler handled) must match
// the name or the SKU, each term by any one of its spellings.
export async function findProducts(tx: TenantTx, query: string, limit = CANDIDATES): Promise<ProductRef[]> {
  const exact = await tx.query<ProductRef>(`SELECT ${PRODUCT_COLUMNS} FROM products WHERE org_id = $1 AND lower(sku) = lower($2)`, [tx.orgId, query.trim()]);
  if (exact.length) return exact;
  const terms = searchTerms(query);
  if (!terms.length) return [];
  // One text per term: its LIKE patterns joined by chr(1), split in SQL.
  const patterns = terms.map((spellings) => spellings.map((w) => `%${likeEscape(w)}%`).join("\u0001"));
  return tx.query<ProductRef>(
    `SELECT ${PRODUCT_COLUMNS} FROM products
      WHERE org_id = $1
        AND (SELECT bool_and((SELECT bool_or(lower(name) LIKE p OR lower(sku) LIKE p) FROM unnest(string_to_array(t, chr(1))) AS p))
               FROM unnest($2::text[]) AS t)
      ORDER BY sku
      LIMIT $3`,
    [tx.orgId, patterns, limit],
  );
}

export async function findProduct(tx: TenantTx, query: string): Promise<Found<ProductRef>> {
  const rows = await findProducts(tx, query, CANDIDATES + 1);
  if (rows.length === 1) return { kind: "one", item: rows[0]! };
  if (rows.length === 0) return { kind: "none" };
  return { kind: "many", candidates: rows.slice(0, CANDIDATES) };
}

const SUPPLIER_COLUMNS = `supplier_id AS "supplierId", name, lead_time_days AS "leadTimeDays", min_order_value::float8 AS "minOrderValue",
  free_freight_over::float8 AS "freeFreightOver", payment_terms AS "paymentTerms", contact_email AS "contactEmail"`;

// An exact name (any letter case) wins; otherwise every word must appear.
export async function findSupplier(tx: TenantTx, query: string): Promise<Found<SupplierRef>> {
  const exact = await tx.query<SupplierRef>(`SELECT ${SUPPLIER_COLUMNS} FROM suppliers WHERE org_id = $1 AND lower(name) = lower($2)`, [tx.orgId, query.trim()]);
  if (exact.length === 1) return { kind: "one", item: exact[0]! };
  const words = wordsOf(query);
  if (!words.length) return { kind: "none" };
  const rows = await tx.query<SupplierRef>(
    `SELECT ${SUPPLIER_COLUMNS} FROM suppliers
      WHERE org_id = $1 AND (SELECT bool_and(lower(name) LIKE p) FROM unnest($2::text[]) AS p)
      ORDER BY name LIMIT $3`,
    [tx.orgId, words.map((w) => `%${likeEscape(w)}%`), CANDIDATES + 1],
  );
  if (rows.length === 1) return { kind: "one", item: rows[0]! };
  if (rows.length === 0) return { kind: "none" };
  return { kind: "many", candidates: rows.slice(0, CANDIDATES) };
}

// The text a tool returns when a name didn't pick out exactly one thing. Same
// words for a product nobody has and for another company's product: nothing
// tells the caller that something exists elsewhere.
export function notFound(what: "product" | "supplier", query: string): string {
  return what === "product"
    ? `No product matches ${JSON.stringify(query)}. Try the SKU, or fewer words (check_stock lists products).`
    : `No supplier matches ${JSON.stringify(query)}. Check the name; an admin can add one with save_supplier.`;
}

export function pickOne(what: "product" | "supplier", query: string, candidates: { label: string }[]): string {
  return `${JSON.stringify(query)} matches more than one ${what}: ${candidates.map((c) => c.label).join("; ")}. Ask the user which one, then call again with the exact ${what === "product" ? "SKU" : "name"}.`;
}
