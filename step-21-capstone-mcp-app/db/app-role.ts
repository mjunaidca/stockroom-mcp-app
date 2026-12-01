// Lets the connector role (stockroom_app, made by migration 0005) log in.
//
//   npm run db:app-role                       local Postgres: LOGIN, no password (it trusts this computer)
//   npm run db:app-role:neon                  Neon: LOGIN with a new random password
//   npm run db:app-role -- --db indus         the same for Indus Retail's own database (also :neon)
//
// On Neon it writes the connector's connection string to .env.neon as
// APP_DATABASE_URL (git ignores .env.neon) and prints only what to run next,
// never the password. You then hand that string to Hyperdrive:
//
//   set -a; source .env.neon; set +a
//   npx wrangler hyperdrive create stockroom-inventory-sales --caching-disabled --connection-string="$APP_DATABASE_URL"
//
// Run it again to rotate the password (then: wrangler hyperdrive update).
// Step 18: staging has its own Neon project and its own file, .env.staging
// (npm run db:app-role:staging), so the string is written back to the file
// the script was started with (DB_ENV_FILE), never into production's.
// Roles are per Neon branch, so each branch needs its own run.
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import pg from "pg";
import { pickTarget } from "./targets.ts";

// Step 07: one database at a time. `-- --db indus` for Indus Retail's own
// database; the default is the shared one. It writes APP_DATABASE_URL (shared)
// or APP_DATABASE_URL_INDUS, so each Hyperdrive config gets its own password.
const target = pickTarget();
const ownerUrl = target.url;
const appVar = target.name === "shared" ? "APP_DATABASE_URL" : `APP_DATABASE_URL_${target.name.toUpperCase()}`;
const hyperdriveName = target.name === "shared" ? "stockroom-inventory-sales" : `stockroom-inventory-${target.name}`;
const owner = new URL(ownerUrl);
const local = ["localhost", "127.0.0.1", "::1"].includes(owner.hostname);

const client = new pg.Client({ connectionString: ownerUrl });
await client.connect();
try {
  const { rows } = await client.query<{ rolbypassrls: boolean; rolsuper: boolean }>(
    "SELECT rolbypassrls, rolsuper FROM pg_roles WHERE rolname = 'stockroom_app'",
  );
  if (!rows[0]) throw new Error("No stockroom_app role yet. Run the migrations first (0005 creates it).");
  if (rows[0].rolbypassrls || rows[0].rolsuper) throw new Error("stockroom_app can skip row-level security. Stop: fix the role before using it.");

  if (local) {
    await client.query("ALTER ROLE stockroom_app LOGIN");
    console.log(`[${target.name}] stockroom_app can log in locally (no password; the local Postgres trusts this computer).`);
  } else {
    // 32 random bytes as base64url: about 256 bits, far past Neon's 60-bit
    // minimum, and only letters, digits, - and _, so it is safe inside the
    // SQL literal below (ALTER ROLE can't take a $1 parameter).
    const password = randomBytes(32).toString("base64url");
    await client.query(`ALTER ROLE stockroom_app LOGIN PASSWORD '${password}'`);
    const app = new URL(ownerUrl);
    app.username = "stockroom_app";
    app.password = password;
    // Hyperdrive wants the DIRECT address; it pools by itself.
    app.hostname = app.hostname.replace("-pooler.", ".");
    const file = process.env.DB_ENV_FILE ?? ".env.neon";
    const before = await readFile(file, "utf8").catch(() => "");
    const kept = before.split("\n").filter((line) => line && !line.startsWith(`${appVar}=`));
    await writeFile(file, [...kept, `${appVar}="${app.toString()}"`, ""].join("\n"), { mode: 0o600 });
    console.log(`stockroom_app has a new password on ${owner.hostname}${owner.pathname}.`);
    console.log(`Its connection string is ${appVar} in ${file}. Next:`);
    console.log(`  set -a; source ${file}; set +a`);
    console.log(`  npx wrangler hyperdrive create ${hyperdriveName} --caching-disabled --connection-string="$` + appVar + `"`);
  }
} finally {
  await client.end();
}
