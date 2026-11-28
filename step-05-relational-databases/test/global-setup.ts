// Runs once, in Node, before any test: rebuilds the TEST sales database from
// the migrations, so every run starts from the same known data.
//
// It needs a local Postgres with a database named stockroom_test
// (createdb stockroom_test). It never touches your dev or Neon databases: it
// refuses any database whose name doesn't end in _test.
import { userInfo } from "node:os";
import pg from "pg";
import { migrate, readMigrations } from "../db/migrate";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? `postgres://${userInfo().username}@localhost:5432/stockroom_test`;

export default async function setup() {
  const url = new URL(TEST_DATABASE_URL);
  if (!url.pathname.endsWith("_test")) {
    throw new Error(`Refusing to reset ${url.pathname.slice(1)}: the test database's name must end in _test.`);
  }
  const client = new pg.Client({ connectionString: TEST_DATABASE_URL });
  try {
    await client.connect();
  } catch (error) {
    throw new Error(
      `Can't reach the test database at ${url.host}${url.pathname}. Start Postgres and run: createdb stockroom_test (${(error as Error).message})`,
    );
  }
  try {
    await client.query("DROP SCHEMA IF EXISTS staging CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
    await migrate(client, await readMigrations(), () => {});
  } finally {
    await client.end();
  }
}
