// Every sales database this server has, for the db scripts (Node, never the
// Worker). Step 07 has more than one: the shared database, plus one
// dedicated database per enterprise company (TENANCY.md).
//
// They come from the env file the script was started with (.env locally,
// .env.neon for Neon):
//   OWNER_DATABASE_URL          the shared database           -> target "shared"
//   OWNER_DATABASE_URL_<NAME>   another database (none in step 21: one shared database)
// Any OWNER_DATABASE_URL_<NAME> adds a target <name>. Its Worker binding is
// HYPERDRIVE_<NAME>, so the names line up across scripts, wrangler.jsonc and
// the D1 tenant registry.
export interface DbTarget {
  name: string;
  // The env var holding this target's owner address.
  envVar: string;
  url: string;
  // The Worker's Hyperdrive binding for this database.
  binding: string;
}

const PREFIX = "OWNER_DATABASE_URL";

export function dbTargets(env: NodeJS.ProcessEnv = process.env): DbTarget[] {
  const targets: DbTarget[] = [];
  for (const [envVar, url] of Object.entries(env)) {
    if (!url || (envVar !== PREFIX && !envVar.startsWith(`${PREFIX}_`))) continue;
    const suffix = envVar.slice(PREFIX.length + 1);
    if (suffix && !/^[A-Z0-9_]+$/.test(suffix)) throw new Error(`${envVar}: use capital letters, digits and _ after ${PREFIX}_.`);
    targets.push({ name: suffix ? suffix.toLowerCase() : "shared", envVar, url, binding: suffix ? `HYPERDRIVE_${suffix}` : "HYPERDRIVE" });
  }
  if (!targets.some((t) => t.name === "shared")) throw new Error(`${PREFIX} is not set. Put it in .env (local) or .env.neon (Neon); see .env.example.`);
  // Shared first, then the dedicated ones in a fixed order.
  return targets.sort((a, b) => (a.name === "shared" ? -1 : b.name === "shared" ? 1 : a.name.localeCompare(b.name)));
}

// Reads `--db <name>` from the command line; "shared" if it is not given.
export function pickTarget(argv: string[] = process.argv, env: NodeJS.ProcessEnv = process.env): DbTarget {
  const i = argv.indexOf("--db");
  const name = i >= 0 ? argv[i + 1] : "shared";
  const all = dbTargets(env);
  const target = all.find((t) => t.name === name);
  if (!target) throw new Error(`No database "${name}". Known: ${all.map((t) => t.name).join(", ")}.`);
  return target;
}
