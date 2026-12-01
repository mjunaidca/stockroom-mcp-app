// Search by meaning (book lessons 19.13 and 19.15): find the company's own
// passages (or products) closest in meaning to a question, cite them, and
// abstain when nothing is close enough.
//
// The order matters:
//  1. Embed the question FIRST, outside the database transaction. The model
//     call is the slow, fallible part; doing it before connecting means a
//     database connection is never held open while we wait on Workers AI.
//  2. Then one read-only transaction through forTenant, which sets the
//     company from the verified token. The query filters by org_id itself AND
//     row-level security filters again: two guards, as for every sales table.
//  3. Keep only passages at or above the threshold. None left = abstain.

import { forTenant, type TenantRoute } from "../platform/db.ts";
import { type Embedder, toPgVector } from "./embed.ts";

export { POLICY_RESULTS, thresholdFor, THRESHOLDS } from "./thresholds.ts";
import { POLICY_RESULTS, thresholdFor } from "./thresholds.ts";

// Once the HNSW index is used (many thousands of rows), Postgres walks the
// graph to the nearest vectors and only THEN drops other companies' rows. By
// default it stops after hnsw.ef_search (40) candidates, so a small company
// in a big shared table could get fewer than three results. strict_order makes
// the walk continue until enough of this company's rows are found, in exact
// distance order. For this transaction only, like app.tenant_id.
async function useIterativeScan(db: { query: (sql: string) => Promise<unknown> }) {
  await db.query("SELECT set_config('hnsw.iterative_scan', 'strict_order', true)");
}

const round = (n: number) => Math.round(n * 1000) / 1000;

export interface PolicyHit {
  title: string;
  documentId: string;
  file: string;
  line: number;
  text: string;
  similarity: number;
}

export type PolicySearch =
  | { abstained: false; passages: PolicyHit[]; threshold: number }
  // closestSimilarity: how near the best passage was, so a person tuning the
  // threshold can see it. The passage itself is NOT returned: offering the
  // closest wrong rule is exactly what abstaining prevents.
  | { abstained: true; reason: "nothing_close_enough" | "no_policies_loaded"; closestSimilarity: number | null; threshold: number };

export async function searchPolicies(tenant: TenantRoute, embedder: Embedder, question: string): Promise<PolicySearch> {
  const [vector] = await embedder.embed([question]);
  const threshold = thresholdFor(embedder.model);

  const rows = await forTenant(tenant, "read", async (db) => {
    await useIterativeScan(db);
    return db.query<{ title: string; document_id: string; file: string; line: number; content: string; similarity: number }>(
      // ORDER BY the distance expression itself (not the similarity alias),
      // so a vector index can serve it once the table is large (prompt 8).
      // embedding_model: only vectors from the model that embedded the
      // question can be compared with it.
      `SELECT d.title, p.document_id, d.file, p.line, p.content,
              1 - (p.embedding <=> $2::vector) AS similarity
         FROM policy_passages p
         JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
        WHERE p.org_id = $1 AND p.embedding_model = $3
        ORDER BY p.embedding <=> $2::vector
        LIMIT $4`,
      [db.orgId, toPgVector(vector!), embedder.model, POLICY_RESULTS],
    );
  });

  if (rows.length === 0) return { abstained: true, reason: "no_policies_loaded", closestSimilarity: null, threshold };
  const passages = rows
    .filter((r) => Number(r.similarity) >= threshold)
    .map((r) => ({ title: r.title, documentId: r.document_id, file: r.file, line: r.line, text: r.content, similarity: round(Number(r.similarity)) }));
  if (passages.length === 0) {
    return { abstained: true, reason: "nothing_close_enough", closestSimilarity: round(Number(rows[0]!.similarity)), threshold };
  }
  return { abstained: false, passages, threshold };
}

export interface ProductHit {
  sku: string;
  name: string;
  description: string;
  listPrice: number;
  // 1 for an exact code match; otherwise how close in meaning.
  similarity: number;
  matchedBy: "code" | "meaning";
}

export type ProductSearch =
  | { abstained: false; products: ProductHit[]; threshold: number }
  | { abstained: true; reason: "nothing_close_enough" | "no_descriptions_loaded"; closestSimilarity: number | null; threshold: number };

// Words in the question shaped like a SKU (OIL-CAN-5, SPC-HLD-200). The
// question set showed search by meaning can rank a product below the
// threshold when the user names it by code (SPC-HLD-200 scored 0.374), so an
// exact code match is checked first: search by words beside search by
// meaning, only where the measurement showed it helps.
export function skuCandidates(text: string): string[] {
  return [...new Set(text.toUpperCase().match(/\b[A-Z0-9]+(?:-[A-Z0-9]+)+\b/g) ?? [])].slice(0, 10);
}

export async function findProducts(tenant: TenantRoute, embedder: Embedder, description: string, limit: number): Promise<ProductSearch> {
  const [vector] = await embedder.embed([description]);
  const threshold = thresholdFor(embedder.model);
  const codes = skuCandidates(description);

  const { byCode, byMeaning } = await forTenant(tenant, "read", async (db) => {
    await useIterativeScan(db);
    return {
    // An unknown code simply matches nothing, so guessing another company's
    // SKU finds nothing either: org_id (and row-level security) still apply.
    byCode: codes.length
      ? await db.query<{ sku: string; name: string; description: string | null; list_price: string }>(
          "SELECT sku, name, description, list_price FROM products WHERE org_id = $1 AND sku = ANY($2::text[]) ORDER BY sku LIMIT $3",
          [db.orgId, codes, limit],
        )
      : [],
    byMeaning: await db.query<{ sku: string; name: string; description: string; list_price: string; similarity: number }>(
      `SELECT sku, name, description, list_price,
              1 - (description_embedding <=> $2::vector) AS similarity
         FROM products
        WHERE org_id = $1 AND description_embedding_model = $3
        ORDER BY description_embedding <=> $2::vector
        LIMIT $4`,
      [db.orgId, toPgVector(vector!), embedder.model, limit],
    ),
    };
  });

  const products: ProductHit[] = byCode.map((r) => ({
    sku: r.sku,
    name: r.name,
    description: r.description ?? "",
    listPrice: Number(r.list_price),
    similarity: 1,
    matchedBy: "code" as const,
  }));
  for (const r of byMeaning) {
    if (products.length >= limit) break;
    if (Number(r.similarity) < threshold || products.some((p) => p.sku === r.sku)) continue;
    products.push({ sku: r.sku, name: r.name, description: r.description, listPrice: Number(r.list_price), similarity: round(Number(r.similarity)), matchedBy: "meaning" });
  }

  if (products.length > 0) return { abstained: false, products, threshold };
  if (byMeaning.length === 0) return { abstained: true, reason: "no_descriptions_loaded", closestSimilarity: null, threshold };
  return { abstained: true, reason: "nothing_close_enough", closestSimilarity: round(Number(byMeaning[0]!.similarity)), threshold };
}
