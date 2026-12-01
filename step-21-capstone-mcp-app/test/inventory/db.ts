// Step 21: test access to Stockroom Inventory's test database.
//
// Until the sales code is deleted, the inventory schema lives in its own test
// database (stockroom_step21_inv_test, built from db/migrations-inventory/ by
// test/global-setup.ts). Two ways in:
//   - withInvDb: the OWNER, for planting data and reading the catalog
//     (locally a superuser, so it skips row-level security);
//   - inventoryRoute: what the app uses, the real forTenant, as the connector
//     role under row-level security. It routes through a test-only binding,
//     HYPERDRIVE_INVENTORY (vitest.config.ts). When sales is deleted this
//     becomes { tier: "shared" } on the one HYPERDRIVE binding.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import type { TenantRoute } from "../../src/platform/db";
import { seedInventory, type DemoCompany } from "../../db/inventory-demo";

const ownerUrl = () => (env as unknown as { TEST_OWNER_DATABASE_URL_INV: string }).TEST_OWNER_DATABASE_URL_INV;
export const connectorUrl = () => (env as unknown as { HYPERDRIVE_INVENTORY: Hyperdrive }).HYPERDRIVE_INVENTORY.connectionString;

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

export const withInvDb = <T>(work: (db: Client) => Promise<T>) => withClient(ownerUrl(), work);
export const asInvConnector = <T>(work: (db: Client) => Promise<T>) => withClient(connectorUrl(), work);

export const inventoryRoute = (orgId: string): TenantRoute => ({ orgId, tier: "dedicated", hyperdriveBinding: "HYPERDRIVE_INVENTORY" });

// A fresh company id per test file, so files never see each other's rows.
export const newOrgId = (label: string) => `org_${label}_${crypto.randomUUID().slice(0, 8)}`;

export const seedDemo = (orgId: string, company: DemoCompany, now?: Date) => withInvDb((db) => seedInventory(db, orgId, company, now));
