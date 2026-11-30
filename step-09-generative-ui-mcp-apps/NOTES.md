# Step 09 notes

Live `/mcp` URL: https://learn-mcp-step-09.mjunaidca.workers.dev/mcp (not deployed yet)

## In my words

**Done when:** _(Muhammad writes this)_

## Local setup

- Local Postgres 17 with pgvector 0.8.2. Databases `stockroom_step09_dev`, `stockroom_step09_test`, `stockroom_step09_indus_dev`, `stockroom_step09_indus_test`.
- `.env` (local owner URLs + Workers AI token), `.env.neon` (copied from step 08: shared = Neon branch `step-07` database `s6`, Indus = project `stockroom-indus`), `.dev.vars` (fresh `BETTER_AUTH_SECRET`). All git-ignored.
- `npm run db:migrate && npm run db:app-role && npm run db:app-role -- --db indus && npm run db:migrate:local`, then `npm test` and `npm run dev`.

## Progress

- Prompt 1 (copy, local part), 2026-11-30: copied from step 08 (skipped README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, WALKTHROUGH, the screenshots, `.env`, `.env.neon`, `.dev.vars`, `node_modules`, `.wrangler`, `dist`, `worker-configuration.d.ts`; kept `evals/` with its fixture and `policies/`). Renamed to learn-mcp-step-09 everywhere (Worker, D1 name, scripts, McpServer name, CIMD User-Agent, BETTER_AUTH_URL, local database names). `compatibility_date` 2026-11-29: 2026-11-30 is "in the future" for the test runtime, which goes by UTC. Reuses step 07's two Hyperdrive configs and the `SETTINGS_CACHE` KV namespace, as step 08 does; no new Neon branch (Muhammad's choice in step 08). D1 `learn-mcp-step-09-auth` (8ab4e72a-a98f-42e3-b290-cc7a6f6bef20) created after a fresh `wrangler login`, migrated remotely (3 migrations). Local databases created and migrated (9 migrations each). Typecheck clean, 144 tests pass, `npm run eval:retrieval` passes. CI: `.github/workflows/step-09.yml` (checkout and setup-node v5).
- **Do not run `npm run db:app-role:neon` in this step.** It resets the `stockroom_app` password the shared Hyperdrive configs hold, and would cut steps 07, 08 and 09 off from both databases.
