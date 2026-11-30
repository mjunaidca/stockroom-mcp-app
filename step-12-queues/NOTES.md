# Step 12 notes

Live `/mcp` URL: https://learn-mcp-step-12.mjunaidca.workers.dev/mcp (not deployed yet)

## In my words

**Done when:** (Muhammad writes this sentence)

**What I learned:** (Muhammad writes three lines at the end)

## Local setup

- Local Postgres 17 with pgvector. Databases `stockroom_step12_dev`, `stockroom_step12_test`, `stockroom_step12_indus_dev`, `stockroom_step12_indus_test`.
- `.env` (local owner URLs + Workers AI token), `.env.neon` (copied from step 11: shared = Neon branch `step-07` database `s6`, Indus = project `stockroom-indus`), `.dev.vars` (fresh `BETTER_AUTH_SECRET`). All git-ignored.
- `npm run db:migrate:all && npm run db:app-role && npm run db:migrate:local`, then `npm test` and `npm run dev`.
- **Do not run `npm run db:app-role:neon` in this step.** It resets the `stockroom_app` password the shared Hyperdrive configs hold, and would cut steps 07 to 11 off from both databases.

## Progress

- Prompt 1 (copy), 2026-11-30: copied step 11 at its last commit (c3cd69b), skipping README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, DEFENCE-CUES, screenshots, `.env`, `.env.neon`, `.dev.vars`, `node_modules`, `.wrangler`, `dist`, `widgets/dist`; kept `skills/`, `widgets/`, `evals/`, `policies/`, `TENANCY.md`. Renamed to learn-mcp-step-12 everywhere (Worker, D1 name, scripts, McpServer name, CIMD User-Agent, BETTER_AUTH_URL, local database names, Hyperdrive name in `db/app-role.ts`, lockfile). `compatibility_date` 2026-11-30 (today in UTC). The Durable Object `UserState` keeps migration tag `v1`: tags are per Worker, and this is a new Worker. Reuses step 07's two Hyperdrive configs and the `SETTINGS_CACHE` KV namespace; no new Neon branch (standing choice since step 08). CI: `.github/workflows/step-12.yml`. Typecheck clean, 216 tests pass, `npm run eval:retrieval` passes.
- Prompt 1 accounts, 2026-11-30: D1 `learn-mcp-step-12-auth` (74fb73d3-5aec-4441-9970-76dac1e34c22) created and migrated remotely (3 migrations). Copied `user`, `organization`, `account`, `member` and `tenant` rows from step 11's D1 (read-only export, temp files deleted): Alpha Distributors (shared) and Indus Retail (dedicated, HYPERDRIVE_INDUS). Sign-in keys, sessions, OAuth clients and tokens were not copied.
- Prompt 2 (plan), 2026-11-30: explanation and choices in DISCUSSION.md. Waiting on Muhammad's picks.
- Prompt 3 mechanical part, 2026-11-30 (while Muhammad is out): queues `learn-mcp-step-12-order-imports` (5a54756f3edd46c8b2dbacb2c669155e) and `learn-mcp-step-12-order-imports-dlq` (e3e1fbda25fe463a9c229bd1359f5f2d) created on Cloudflare (free plan allows them). `wrangler.jsonc`: producer binding `ORDER_IMPORTS`, consumer for the main queue (batch 5, wait 2 s, 5 tries 30 s apart, then DLQ, at most 3 runs at once) and a consumer for the DLQ. No `queue()` handler yet (prompt 5). Typecheck clean, 216 tests pass. Settings explained in DISCUSSION.md; open to change.
- Prompt 2 (plan) closed, 2026-11-30: seven picks in DISCUSSION.md (decisions table).
- Database change, 2026-11-30: `db/migrations/0011_order_imports.sql` (additive): `orders.source_ref` with `UNIQUE (org_id, source_ref)`; `imports` (who, size, stop reason; no progress counter); `import_outcomes` (one row per order in the file: imported, already_imported, failed or refused, with row numbers and reason). Forced row-level security and minimal grants (no DELETE, no TRUNCATE). Applied to the local dev and Indus dev databases only; NOT to Neon yet (that happens at deploy). `test/data-matrix.test.ts` found the two new tables by itself and failed 3 checks until they were added to its lists (16 company tables, grants, query check). Checked by hand: a second insert with the same company and source_ref saves nothing. 216 tests pass.
- Prompt 4 (`bulk_import_orders`), 2026-11-30: `src/imports.ts` (CSV reader with quotes; `parseImport`: file problems refuse the call, row problems fail only their order with row numbers; `packEnvelopes`: whole orders, at most 50 rows each; `recordImport` saves the `imports` row and the file-rejected outcomes in one transaction BEFORE queueing; `stopImport` if the queue refuses, so no import waits forever). Tool in `src/index.ts`: admins only, counted by the write limit, every envelope carries `toEnvelope(tenant)`; replies "accepted, nothing saved yet" with the import ID. A file where no order is valid starts nothing. Tests: `test/import-start.test.ts` (9), `bulk_import_orders` added to the write-limit guard and the tools/list hints test. 225 tests pass.
