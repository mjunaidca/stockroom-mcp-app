// Direct access to the TEST sales database from inside a test (the Workers
// runtime), as the OWNER (locally a superuser, so it skips row-level
// security). For planting data and inspecting roles; tools never use it.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { copyDemoInto } from "../db/demo";

export async function withTestDb<T>(work: (db: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: (env as unknown as { TEST_OWNER_DATABASE_URL: string }).TEST_OWNER_DATABASE_URL });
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
export const seedCompany = (orgId: string) => withTestDb((db) => copyDemoInto(db, orgId));
