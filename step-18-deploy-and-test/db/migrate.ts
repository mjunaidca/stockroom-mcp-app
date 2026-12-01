// The migration runner: applies db/migrations/NNNN_name.sql in order, once
// each, and records what ran in public.schema_migrations (book lesson 19.6).
// It runs on your computer with Node, not in the Worker:
//
//   npm run db:migrate              every database in .env (the local Postgres)
//   npm run db:migrate:neon         every database in .env.neon (the step-07 Neon branch, reused by Step 08,
//                                   plus each enterprise tenant's own Neon project)
// "Every database" = OWNER_DATABASE_URL and each OWNER_DATABASE_URL_<NAME>; see db/targets.ts.
// (db:migrate:all and db:migrate:all:neon are the same commands under the name the README uses.)
//
// It connects as the OWNER role, the only role allowed to change the schema.
// The Worker never sees this address: it has only the connector role,
// through Hyperdrive. (Use Neon's DIRECT address here, not -pooler: the
// runner holds a session-level advisory lock, which a pooler can't keep.)
//   add  -- status                  to list what has run, without applying anything
//
// Rules it enforces:
// - Each file runs inside its own transaction, so a file that fails leaves
//   nothing half done (Postgres can roll back CREATE TABLE, unlike some databases).
// - A file that already ran is never run again. If its text changed since, the
//   runner stops: fix forward with a new numbered file instead of editing history.
// - An advisory lock stops two runs at once from applying the same file twice.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import { dbTargets } from "./targets.ts";

const MIGRATIONS_DIR = join(import.meta.dirname, "migrations");
// Any fixed number works; it only has to be the same for every run.
const LOCK_ID = 5_050_505;

export interface MigrationFile {
  name: string;
  sql: string;
  checksum: string;
}

export async function readMigrations(dir = MIGRATIONS_DIR): Promise<MigrationFile[]> {
  const names = (await readdir(dir)).filter((name) => /^\d{4}_[a-z0-9_]+\.sql$/.test(name)).sort();
  return Promise.all(
    names.map(async (name) => {
      const sql = await readFile(join(dir, name), "utf8");
      return { name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
    }),
  );
}

// Applies every file that has not run yet. Returns the names it applied.
export async function migrate(client: pg.Client, files: MigrationFile[], log = console.log): Promise<string[]> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      name       text PRIMARY KEY,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
  await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
  try {
    const { rows } = await client.query<{ name: string; checksum: string }>(
      "SELECT name, checksum FROM public.schema_migrations",
    );
    const done = new Map(rows.map((row) => [row.name, row.checksum]));
    const applied: string[] = [];
    for (const file of files) {
      const previous = done.get(file.name);
      if (previous !== undefined) {
        if (previous !== file.checksum) {
          throw new Error(`${file.name} changed after it was applied. Undo your edit and add a new migration instead.`);
        }
        continue;
      }
      log(`applying ${file.name}`);
      await client.query("BEGIN");
      try {
        await client.query(file.sql);
        await client.query("INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)", [
          file.name,
          file.checksum,
        ]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`${file.name} failed, nothing from it was kept: ${(error as Error).message}`);
      }
      applied.push(file.name);
    }
    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]);
  }
}

// Step 07: runs over EVERY sales database (the shared one and each
// dedicated tenant database), in order, and stops at the first failure, so
// two databases can't drift apart silently. `-- status` lists each one.
async function main() {
  const files = await readMigrations();
  for (const target of dbTargets()) {
    const client = new pg.Client({ connectionString: target.url });
    await client.connect();
    try {
      if (process.argv[2] === "status") {
        const { rows } = await client
          .query<{ name: string; applied_at: Date }>("SELECT name, applied_at FROM public.schema_migrations ORDER BY name")
          .catch(() => ({ rows: [] as { name: string; applied_at: Date }[] }));
        const ran = new Map(rows.map((row) => [row.name, row.applied_at]));
        console.log(`[${target.name}]`);
        for (const file of files) console.log(`  ${ran.has(file.name) ? "applied" : "pending"}  ${file.name}`);
        continue;
      }
      const applied = await migrate(client, files, (line) => console.log(`[${target.name}] ${line}`));
      console.log(`[${target.name}] ${applied.length ? `done: ${applied.length} applied` : "nothing to apply, the database is up to date"}`);
    } catch (error) {
      throw new Error(`[${target.name}] migration failed; the databases after it were not touched: ${(error as Error).message}`);
    } finally {
      await client.end();
    }
  }
}

// Run main() only when this file is started directly (node db/migrate.ts),
// not when the test setup imports migrate() from it.
if (import.meta.filename === process.argv[1]) {
  main().catch((error: unknown) => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
