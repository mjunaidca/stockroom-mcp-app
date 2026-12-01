# Step 18 notes

Live `/mcp` URL: https://stockroom-mcp.mjunaidca.workers.dev/mcp (production; the staging URL is added in prompt 3)

From step 13 to step 20 every step deploys to this one stable Worker.

## In my words

**Done when:** _(Muhammad writes this)_

**What I learned:** _(Muhammad writes this at the end)_

## Local setup

- Local Postgres 17 with pgvector. Databases `stockroom_step18_dev`, `stockroom_step18_indus_dev`, `stockroom_step18_test`, `stockroom_step18_indus_test`, cloned from step 17's with `createdb -T` (seed data and migrations up to 0016).
- `.env`, `.env.neon`, `.dev.vars`: git-ignored, copied from step 17 (local database names changed to `step18`). `.env.neon` points at the same Neon databases as steps 13 to 17. The local D1 state (`.wrangler/state`) is copied too, so the local sign-in the eval uses still works.
- `npm test`, `npm run dev`, `npm run evals`.
- **Do not run `npm run db:app-role:neon`.** It resets the `stockroom_app` password the shared Hyperdrive configs hold and would cut production off (it reaches Neon through step 07's Hyperdrive configs).

## Progress

- Prompt 1 (copy), 2026-12-01: copied step 17 at tag `step-17-done` (3d349dd) with `git archive`, skipping README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, the screenshots, env files, `node_modules`, `.wrangler`, `dist`. Kept SECURITY.md, TENANCY.md, TESTING.md and OBSERVABILITY.md (living documents). The README's new Worker (`learn-mcp-step-18`) and `step-18` Neon branch are superseded by the standing decision that steps 13 to 20 deploy to `stockroom-mcp` (production); this step's real new environment is staging, planned in prompt 2. Renamed only the local database names and the package description; `compatibility_date` stays `2026-11-30`. CI: `.github/workflows/step-18.yml` (a copy of step 17's, paths changed). Typecheck clean, 380 tests pass, `npm run eval:retrieval` passes.
- Found on the way: `npm audit` now reports one critical advisory, `cross-spawn` 7.0.6 (command injection on Windows batch files), pulled in by `@modelcontextprotocol/ext-apps` → `@modelcontextprotocol/client`. A dev-time process spawner, not in the Worker bundle; decided in prompt 2 or 3.
- Found on the way: the account had **10 of 10 free-plan D1 databases** (`stockroom-mcp-auth` plus steps 04 to 12). Muhammad chose to retire steps 04 to 12 (DISCUSSION.md). 2026-12-01: each old D1 exported to `~/stockroom-backups/d1-2026-12-01/` (outside the repo), then Workers `learn-mcp-step-04` to `-12` and D1s `learn-mcp-step-04-auth` to `-12-auth` deleted (step 12's Worker first had to be removed as consumer of its two queues; the queues `learn-mcp-step-12-order-imports(-dlq)` remain, empty and unused). Now 1 of 10 D1s used. Not touched: step 07's Hyperdrive configs and KV namespace, which production still uses. Production `/mcp` still answers 401 without a token.
- Prompt 2 (plan), 2026-12-01: ENVIRONMENTS.md (dev, staging, production; three decisions; rollback-safety rules). Checked against Cloudflare's docs: bindings and vars are not inherited by an environment, so staging declares every one; an environment deploys as `<name>-<env>`.
- Prompt 3 (environments), 2026-12-01, so far: staging resources created: D1 `stockroom-mcp-staging-auth` (3 migrations applied), KV `stockroom-mcp-staging-settings`, queues `stockroom-mcp-staging-order-imports`, `-events` and their DLQs, Hyperdrive `stockroom-mcp-staging-sales` and `stockroom-mcp-staging-indus` (caching off, as `stockroom_app`). Neon project `stockroom-staging` (AWS us-east-2), databases `neondb` and `stockroom_indus`, built by `npm run db:migrate:staging` (16 migrations each, demo company only). One `stockroom_app` role serves both databases (Neon roles are per branch, not per database), so `APP_DATABASE_URL_INDUS` reuses its password; running `db:app-role:staging -- --db indus` would rotate it and break the shared Hyperdrive config. `wrangler.jsonc` `env.staging`; scripts `deploy` (= staging), `deploy:staging`, `deploy:production`, `db:*:staging`. Typecheck clean, 380 tests pass.
- To do before the step ends: reset the `stockroom-staging` `neondb_owner` password (it was pasted in chat, 2026-12-01; Muhammad chose to keep it for now), then update `.env.staging`.
- Staging deployed 2026-12-01: `stockroom-mcp-staging` version ae4c6c30, https://stockroom-mcp-staging.mjunaidca.workers.dev/mcp. Its three secrets generated with Node's crypto into a temporary file outside the repo, uploaded with `wrangler deploy --secrets-file`, the file deleted; nobody saw them. Debugging: the first request answered **404**, not 401. Guess: the new workers.dev hostname was still propagating (the protected-resource metadata on the same host already answered). Checked a minute later: 401 with the right `WWW-Authenticate`. Production untouched (still 9a5aeeb8, 401).
- Staging companies, 2026-12-01: Muhammad signed up in Claude (`Alpha`, main email) and ChatGPT (`Indus`, second email). In staging's D1: renamed to **Alpha Distributors (staging)** (shared tier) and **Indus Retail (staging)** (set to dedicated, `HYPERDRIVE_INDUS`). `npm run db:seed:staging` copied the demo sales into each (Indus with `--db indus`); `npm run embed:staging` loaded each company's policies (alpha: 13 passages, indus: 11) and 18 product descriptions with bge-m3.
- Staging live check, 2026-12-01: Claude (STAGING connector) answered Alpha Distributors (staging), best customer Lahore Fresh, PKR 1,166,530 (`staging-claude.png`); ChatGPT answered Indus Retail (staging), same figures (`staging-chatgpt.png`). The figures match because both got the same demo data, so these screenshots prove each app reaches staging and the right company, not that Indus reads its own database; the cross-tenant suite proves that, and the prompt 5 plan adds a marker row per company to make it visible live.
