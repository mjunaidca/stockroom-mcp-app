// Step 21: put the LOCAL eval company back to the demo data before an eval.
//
//   node evals/reset-local.ts <company-id>     (stop npm run dev first)
//
// Why: many cases write (draft, submit, receive, adjust). A case run after
// another session has used the same data meets a world where its job is
// already done, and the model rightly does nothing, so the case "fails"
// without anything being wrong (an acceptance run on 2026-12-02 did exactly
// this: 28/30). The eval measures tool choice, so every run starts from the
// same seeded shelf.
//
// It rebuilds the local dev database only (the one in .env), never a remote
// one: it refuses any address that isn't this computer.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const STEP = join(dirname(fileURLToPath(import.meta.url)), "..");

const orgId = process.argv[2];
if (!orgId) throw new Error("usage: node evals/reset-local.ts <company-id>");
const envText = readFileSync(join(STEP, ".env"), "utf8");
const url = /^OWNER_DATABASE_URL=(.+)$/m.exec(envText)?.[1]?.trim();
if (!url) throw new Error("OWNER_DATABASE_URL is not in .env");
const db = new URL(url);
if (!["localhost", "127.0.0.1", ""].includes(db.hostname)) throw new Error("reset-local only rebuilds a database on this computer.");
const name = db.pathname.slice(1);

const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { stdio: "inherit", cwd: STEP });
run("dropdb", ["--if-exists", name]);
run("createdb", [name]);
run("npm", ["run", "db:migrate"]);
run("npm", ["run", "db:app-role"]);
run("npm", ["run", "db:seed", "--", orgId, "ridgeline"]);
// The eval measures tool choice, not plan limits (as in CI).
run("npm", ["run", "db:plan", "--", orgId, "enterprise"]);
// The buying playbook the 28-buying-rules case reads.
const sections = JSON.stringify([
  { title: "Preferred suppliers", items: ["Summit for PEX and copper", "Prairie for heating parts and pumps"] },
  { title: "Sign-off", items: ["The owner or an admin approves orders over the approval limit", "Nobody approves an order they built or added to"] },
]);
run("psql", [name, "-qc", `SELECT set_config('app.tenant_id', '${orgId.replace(/'/g, "")}', false); INSERT INTO company_playbook (org_id, sections, updated_by) VALUES ('${orgId.replace(/'/g, "")}', '${sections}', 'eval-setup')`]);
console.log(`${name}: ${orgId} reset to Ridgeline's demo data. Start npm run dev, then sign in (evals/README.md).`);
