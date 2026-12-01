// Direct access to the TEST sales database from inside a test (the Workers
// runtime), as the OWNER (locally a superuser, so it skips row-level
// security). For planting data and inspecting roles; tools never use it.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { copyDemoInto } from "../db/demo";

// Step 07: "shared" is the shared test database; "indus" is Indus Retail's
// dedicated test database (the enterprise tier).
export type TestDb = "shared" | "indus";

export async function withTestDb<T>(work: (db: Client) => Promise<T>, which: TestDb = "shared"): Promise<T> {
  const urls = env as unknown as { TEST_OWNER_DATABASE_URL: string; TEST_OWNER_DATABASE_URL_INDUS: string };
  const client = new Client({ connectionString: which === "indus" ? urls.TEST_OWNER_DATABASE_URL_INDUS : urls.TEST_OWNER_DATABASE_URL });
  // See src/platform/db.ts: the last error when a Workers socket closes is expected.
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

// Gives a company the demo's sample sales (the same thing npm run db:seed does).
export const seedCompany = (orgId: string, which: TestDb = "shared") => withTestDb((db) => copyDemoInto(db, orgId), which);

// Moves a company to the enterprise tier in the D1 tenant registry (what an
// operator does when Indus Retail signs), or back to shared.
export async function setTier(orgId: string, tier: "shared" | "dedicated", binding: string | null = tier === "dedicated" ? "HYPERDRIVE_INDUS" : null) {
  await env.DB.prepare(`UPDATE "tenant" SET "tier" = ?, "hyperdrive_binding" = ? WHERE "org_id" = ?`).bind(tier, binding, orgId).run();
}

// Step 08: loads a company's policies and product descriptions into a test
// database, as npm run embed does, with the test embedder (no network).
import alphaCredit from "../policies/alpha/credit-terms.md?raw";
import alphaDiscounts from "../policies/alpha/discounts.md?raw";
import alphaReturns from "../policies/alpha/returns.md?raw";
import indusCredit from "../policies/indus/credit-terms.md?raw";
import indusDiscounts from "../policies/indus/discounts.md?raw";
import indusReturns from "../policies/indus/returns.md?raw";
import { testEmbedder, toPgVector } from "../src/sales/embed";
import { replaceDocument } from "../src/sales/policies";
import { PRODUCT_DESCRIPTIONS } from "../db/product-descriptions";

export const POLICY_FILES = {
  alpha: { "credit-terms": alphaCredit, discounts: alphaDiscounts, returns: alphaReturns },
  indus: { "credit-terms": indusCredit, discounts: indusDiscounts, returns: indusReturns },
} as const;

export async function loadPolicies(orgId: string, folder: keyof typeof POLICY_FILES, which: TestDb = "shared") {
  await withTestDb(async (db) => {
    await db.query("BEGIN");
    await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const tx = { orgId, query: async (sql: string, params?: unknown[]) => (await db.query(sql, params)).rows };
    for (const [documentId, text] of Object.entries(POLICY_FILES[folder])) {
      await replaceDocument(tx, testEmbedder, { documentId, file: `policies/${folder}/${documentId}.md`, text, updatedBy: "loader" });
    }
    const { rows } = await db.query<{ sku: string }>("SELECT sku FROM products WHERE org_id = $1", [orgId]);
    const described = rows.filter((r) => PRODUCT_DESCRIPTIONS[r.sku]);
    const vectors = await testEmbedder.embed(described.map((r) => PRODUCT_DESCRIPTIONS[r.sku]!));
    for (const [i, r] of described.entries()) {
      await db.query(
        "UPDATE products SET description = $3, description_embedding = $4::vector, description_embedding_model = $5 WHERE org_id = $1 AND sku = $2",
        [orgId, r.sku, PRODUCT_DESCRIPTIONS[r.sku], toPgVector(vectors[i]!), testEmbedder.model],
      );
    }
    await db.query("COMMIT");
  }, which);
}
