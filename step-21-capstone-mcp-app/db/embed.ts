// Loads a company's policies and product descriptions, with their
// embeddings (Step 08). Runs on your computer with Node, as the OWNER role,
// like the other db scripts; the Worker never runs it.
//
//   npm run embed -- <company-id> --policies alpha              (database in .env)
//   npm run embed:neon -- <company-id> --policies indus --db indus
//   add --prune to also remove documents whose file was deleted (see below)
//
// --policies names a folder under policies/ (alpha, indus). --db picks the
// database the company LIVES in, as for db:seed (shared unless given).
//
// The embedder: bge-m3 through the Workers AI REST API, which needs
// WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN (Workers AI permission) in
// the env file. EMBEDDINGS=test uses the test embedder instead (no network):
//   EMBEDDINGS=test npm run embed -- <company-id> --policies alpha
//
// --prune also removes documents that this loader put there earlier
// (updated_by = 'loader') whose file is no longer in the folder: a retired
// policy file means a retired policy. Documents an admin added or replaced
// with add_policy_document are never touched by it.
//
// Everything for the company happens in ONE transaction with the company set,
// so a failure halfway (the model, the network) leaves the old documents in
// place. Running it again replaces each document: it is safe to repeat.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import { type Embedder, restEmbedder, testEmbedder, toPgVector } from "../src/sales/embed.ts";
import { replaceDocument } from "../src/sales/policies.ts";
import { PRODUCT_DESCRIPTIONS } from "./product-descriptions.ts";
import { pickTarget } from "./targets.ts";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

export function embedderFromEnv(env: NodeJS.ProcessEnv = process.env): Embedder {
  // Read as a plain string: wrangler types narrows EMBEDDINGS to the value
  // in wrangler.jsonc, but here it comes from the shell.
  const mode: string | undefined = env.EMBEDDINGS;
  if (mode === "test") return testEmbedder;
  const accountId = env.WORKERS_AI_ACCOUNT_ID;
  const token = env.WORKERS_AI_API_TOKEN;
  if (!accountId || !token) {
    throw new Error("Set WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN in the env file (see .env.example), or run with EMBEDDINGS=test.");
  }
  return restEmbedder(accountId, token);
}

const orgId = process.argv[2];
const folder = arg("--policies");
if (!orgId || orgId.startsWith("--") || !folder || !/^[a-z0-9-]+$/.test(folder)) {
  console.error("Usage: npm run embed -- <company-id> --policies <alpha|indus> [--db indus]");
  process.exit(1);
}
const target = pickTarget();
const embedder = embedderFromEnv();
const dir = join(import.meta.dirname, "..", "policies", folder);
const files = (await readdir(dir)).filter((f) => /^[a-z0-9-]+\.md$/.test(f)).sort();

const client = new pg.Client({ connectionString: target.url });
client.on("error", (error) => console.error("database connection error:", error.message));
await client.connect();
try {
  await client.query("BEGIN");
  // Row-level security is forced even for the owner, so name the company.
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  const tx = { orgId, query: async (sql: string, params?: unknown[]) => (await client.query(sql, params)).rows };

  for (const file of files) {
    const stored = await replaceDocument(tx, embedder, {
      documentId: file.replace(/\.md$/, ""),
      file: `policies/${folder}/${file}`,
      text: await readFile(join(dir, file), "utf8"),
      updatedBy: "loader",
    });
    console.log(`[${target.name}] ${orgId}: ${stored.title} (${stored.file}) ${stored.passages} passages${stored.replaced ? ", replaced" : ""}`);
  }

  if (process.argv.includes("--prune")) {
    const keep = files.map((f) => f.replace(/\.md$/, ""));
    const { rows: gone } = await client.query<{ document_id: string }>(
      "DELETE FROM policy_documents WHERE org_id = $1 AND updated_by = 'loader' AND NOT (document_id = ANY($2)) RETURNING document_id",
      [orgId, keep],
    );
    for (const g of gone) console.log(`[${target.name}] ${orgId}: removed ${g.document_id} (its file is gone)`);
  }

  // Product descriptions: only for SKUs this company actually has.
  const { rows: products } = await client.query<{ sku: string }>("SELECT sku FROM products WHERE org_id = $1 ORDER BY sku", [orgId]);
  const described = products.filter((p) => PRODUCT_DESCRIPTIONS[p.sku]);
  if (products.length === 0) console.log(`[${target.name}] ${orgId}: no products yet (run db:seed first); skipped descriptions`);
  const vectors = await embedder.embed(described.map((p) => PRODUCT_DESCRIPTIONS[p.sku]!));
  for (const [i, p] of described.entries()) {
    await client.query(
      `UPDATE products SET description = $3, description_embedding = $4::vector, description_embedding_model = $5
        WHERE org_id = $1 AND sku = $2`,
      [orgId, p.sku, PRODUCT_DESCRIPTIONS[p.sku], toPgVector(vectors[i]!), embedder.model],
    );
  }
  if (described.length) console.log(`[${target.name}] ${orgId}: ${described.length} product descriptions embedded`);

  await client.query("COMMIT");
  console.log(`done, with ${embedder.model}`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await client.end();
}
