// Step 18: does this commit's tool wording still need the behavioural eval?
//
//   node evals/needs-eval.ts        prints the contract fingerprint and "needed" or "measured"
//
// The fingerprint is a hash of test/__snapshots__/tools.json: every tool
// name, description and schema, i.e. everything the model reads. A wording
// change changes it (and fails the contract test until the snapshot is
// updated). If a committed report in evals/results/ has the same fingerprint
// and "Verdict: PASS", this wording was already measured on the laptop and CI
// skips the eval. CI also remembers its own passing runs (a cache keyed by
// the fingerprint), so the eval runs once per wording, not once per push.
// In GitHub Actions it writes contract= and needed= to $GITHUB_OUTPUT.
import { createHash } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const HERE = import.meta.dirname;
const contract = createHash("sha256").update(readFileSync(join(HERE, "..", "test", "__snapshots__", "tools.json"))).digest("hex").slice(0, 16);
const measured = readdirSync(join(HERE, "results"))
  .filter((f) => f.endsWith(".md"))
  .some((f) => {
    const text = readFileSync(join(HERE, "results", f), "utf8");
    return text.includes(`Tool contract: ${contract}`) && text.includes("Verdict: PASS");
  });

console.log(`tool contract ${contract}: ${measured ? "measured (a committed passing eval has this wording)" : "needed"}`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `contract=${contract}\nneeded=${!measured}\n`);
