// Runs once, in Node, before any test: rebuilds the TEST sales database from
// the migrations, so every run starts from the same known data.
//
// It needs a local Postgres with a database named stockroom_step21_test
// (createdb stockroom_step21_test). It never touches your dev or Neon databases: it
// refuses any database whose name doesn't end in _test.
import { userInfo } from "node:os";
import pg from "pg";
import { migrate, readMigrations } from "../db/migrate.ts";

export const TEST_OWNER_URL = process.env.TEST_OWNER_URL ?? `postgres://${userInfo().username}@localhost:5432/stockroom_step21_test`;
// The same database as the connector role. The Hyperdrive binding insists
// on a password in the address, but the local Postgres trusts connections
// from this computer and never checks it, so this word is a placeholder,
// not a secret (the role has no password at all).
const asApp = (owner: string) => {
  const app = new URL(owner);
  app.username = "stockroom_app";
  app.password = "unused-local-trust";
  return app.toString();
};
export const TEST_APP_URL = asApp(TEST_OWNER_URL);

// Step 07: Indus Retail's dedicated database, a second local test database
// built from the SAME migrations (createdb stockroom_step21_indus_test).
export const TEST_OWNER_URL_INDUS =
  process.env.TEST_OWNER_URL_INDUS ?? `postgres://${userInfo().username}@localhost:5432/stockroom_step21_indus_test`;
export const TEST_APP_URL_INDUS = asApp(TEST_OWNER_URL_INDUS);

// Step 21: Stockroom Inventory's test database, built from its OWN fresh
// migrations (db/migrations-inventory/), next to the sales ones while the
// sales code still exists (createdb stockroom_step21_inv_test). Inventory
// tests reach it through a test-only Hyperdrive binding, HYPERDRIVE_INVENTORY
// (vitest.config.ts, test/inventory/db.ts). When the sales code is deleted,
// this becomes THE test database and the binding goes away.
export const TEST_OWNER_URL_INV =
  process.env.TEST_OWNER_URL_INV ?? `postgres://${userInfo().username}@localhost:5432/stockroom_step21_inv_test`;
export const TEST_APP_URL_INV = asApp(TEST_OWNER_URL_INV);
const INVENTORY_MIGRATIONS = new URL("../db/migrations-inventory", import.meta.url).pathname;

export default async function setup() {
  for (const owner of [TEST_OWNER_URL, TEST_OWNER_URL_INDUS]) await reset(owner);
  await reset(TEST_OWNER_URL_INV, INVENTORY_MIGRATIONS);
}

async function reset(ownerUrl: string, migrationsDir?: string) {
  const url = new URL(ownerUrl);
  if (!url.pathname.endsWith("_test")) {
    throw new Error(`Refusing to reset ${url.pathname.slice(1)}: the test database's name must end in _test.`);
  }
  const client = new pg.Client({ connectionString: ownerUrl });
  try {
    await client.connect();
  } catch (error) {
    throw new Error(
      `Can't reach the test database at ${url.host}${url.pathname}. Start Postgres and run: createdb ${url.pathname.slice(1)} (${(error as Error).message})`,
    );
  }
  try {
    await client.query("DROP SCHEMA IF EXISTS staging CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, await readMigrations(migrationsDir), () => {});
    // 0005 makes the connector role NOLOGIN; let it log in here.
    await client.query("ALTER ROLE stockroom_app LOGIN");
  } finally {
    await client.end();
  }
}
