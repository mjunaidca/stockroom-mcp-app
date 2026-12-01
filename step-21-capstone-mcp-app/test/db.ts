// Direct access to the TEST business database from inside a test (the
// Workers runtime). Two ways in:
//   - withTestDb: the OWNER (locally a superuser, so it skips row-level
//     security), for planting data and inspecting roles; tools never use it;
//   - asConnector: the connector role the Worker uses, under row-level
//     security, the same address as the HYPERDRIVE binding in tests.
import { env } from "cloudflare:workers";
import { Client } from "pg";

async function withClient<T>(url: string, work: (db: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  // See src/platform/db.ts: the last error when a Workers socket closes is expected.
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

const ownerUrl = () => (env as unknown as { TEST_OWNER_DATABASE_URL: string }).TEST_OWNER_DATABASE_URL;

export const withTestDb = <T>(work: (db: Client) => Promise<T>) => withClient(ownerUrl(), work);
export const asConnector = <T>(work: (db: Client) => Promise<T>) => withClient(env.HYPERDRIVE.connectionString, work);
