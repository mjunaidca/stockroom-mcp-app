# Step 11 notes

Live `/mcp` URL: https://learn-mcp-step-11.mjunaidca.workers.dev/mcp (not deployed yet)

## In my words

**Done when:** (Muhammad writes this)

**What I learned:** (Muhammad writes three lines at the end)

## Local setup

- Local Postgres 17 with pgvector. Databases `stockroom_step11_dev`, `stockroom_step11_test`, `stockroom_step11_indus_dev`, `stockroom_step11_indus_test`.
- `.env` (local owner URLs + Workers AI token), `.env.neon` (copied from step 10: shared = Neon branch `step-07` database `s6`, Indus = project `stockroom-indus`), `.dev.vars` (fresh `BETTER_AUTH_SECRET`). All git-ignored.
- `npm run db:migrate && npm run db:app-role && npm run db:app-role -- --db indus && npm run db:migrate:local`, then `npm test` and `npm run dev`.
- **Do not run `npm run db:app-role:neon` in this step.** It resets the `stockroom_app` password the shared Hyperdrive configs hold, and would cut steps 07 to 10 off from both databases.

## Progress

- Prompt 1 (copy), 2026-11-30: copied from step 10 (skipped README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, DEFENCE-CUES, the screenshots, `.env`, `.env.neon`, `.dev.vars`, `node_modules`, `.wrangler`, `dist`, `widgets/dist`; kept `skills/`, `widgets/`, `evals/`, `policies/`, `TENANCY.md`). Renamed to learn-mcp-step-11 everywhere (Worker, D1 name, scripts, McpServer name, CIMD User-Agent, BETTER_AUTH_URL, local database names, Hyperdrive name in `db/app-role.ts`). `compatibility_date` 2026-11-30 (today in UTC). Reuses step 07's two Hyperdrive configs and the `SETTINGS_CACHE` KV namespace; no new Neon branch (his standing choice since step 08). CI: `.github/workflows/step-11.yml`. Typecheck clean, 180 tests pass, `npm run eval:retrieval` passes.
- Prompt 1 accounts, 2026-11-30: D1 `learn-mcp-step-11-auth` (2582cb3f-fd49-4eb0-9e3e-6da5c2a04ee5) created and migrated remotely (3 migrations). Copied `user`, `organization`, `account`, `member` and `tenant` rows from step 10's D1 (read-only export, temp files deleted): Alpha Distributors (shared) and Indus Retail (dedicated, HYPERDRIVE_INDUS). Sign-in keys, sessions, OAuth clients and tokens were not copied. Same org IDs, so the Neon data, embeddings and playbooks are already there.
