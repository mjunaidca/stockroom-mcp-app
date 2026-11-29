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
  // See src/db.ts: the last error when a Workers socket closes is expected.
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
