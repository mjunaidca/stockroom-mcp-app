// Runs once, in Node, before any test: rebuilds the TEST sales database from
// the migrations, so every run starts from the same known data.
//
// It needs a local Postgres with a database named stockroom_step06_test
// (createdb stockroom_step06_test). It never touches your dev or Neon databases: it
// refuses any database whose name doesn't end in _test.
import { userInfo } from "node:os";
import pg from "pg";
import { migrate, readMigrations } from "../db/migrate";

export const TEST_OWNER_URL = process.env.TEST_OWNER_URL ?? `postgres://${userInfo().username}@localhost:5432/stockroom_step06_test`;
// The same database as the connector role. The Hyperdrive binding insists
// on a password in the address, but the local Postgres trusts connections
// from this computer and never checks it, so this word is a placeholder,
// not a secret (the role has no password at all).
const app = new URL(TEST_OWNER_URL);
app.username = "stockroom_app";
app.password = "unused-local-trust";
export const TEST_APP_URL = app.toString();

export default async function setup() {
  const url = new URL(TEST_OWNER_URL);
  if (!url.pathname.endsWith("_test")) {
    throw new Error(`Refusing to reset ${url.pathname.slice(1)}: the test database's name must end in _test.`);
  }
  const client = new pg.Client({ connectionString: TEST_OWNER_URL });
  try {
    await client.connect();
  } catch (error) {
    throw new Error(
      `Can't reach the test database at ${url.host}${url.pathname}. Start Postgres and run: createdb stockroom_step06_test (${(error as Error).message})`,
    );
  }
  try {
    await client.query("DROP SCHEMA IF EXISTS staging CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, await readMigrations(), () => {});
    // 0005 makes the connector role NOLOGIN; let it log in here.
    await client.query("ALTER ROLE stockroom_app LOGIN");
  } finally {
    await client.end();
  }
}
