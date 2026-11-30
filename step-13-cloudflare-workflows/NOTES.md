# Step 13 notes

Live `/mcp` URL: https://stockroom-mcp.mjunaidca.workers.dev/mcp (not deployed yet). From step 13 to step 20 every step deploys to this one stable Worker.

## In my words

**Done when:**

**What I learned:**

-
-
-

## Local setup

- Local Postgres 17 with pgvector. Databases `stockroom_step13_dev`, `stockroom_step13_test`, `stockroom_step13_indus_dev`, `stockroom_step13_indus_test`.
- `.env` (local owner URLs + Workers AI token), `.env.neon` (copied from step 12: shared = Neon branch `step-07` database `s6`, Indus = project `stockroom-indus`), `.dev.vars` (fresh `BETTER_AUTH_SECRET`). All git-ignored.
- `npm run db:migrate:all && npm run db:app-role && npm run db:migrate:local`, then `npm test` and `npm run dev`.
- **Do not run `npm run db:app-role:neon` in this step.** It resets the `stockroom_app` password the shared Hyperdrive configs hold, and would cut steps 07 to 12 off from both databases.

## Progress

- Prompt 1 (copy), 2026-11-30: copied step 12 at its last commit (a1dc774, tag `step-12-done`) with `git archive`, skipping README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, screenshots, `.env`, `.env.neon`, `.dev.vars`, `node_modules`, `.wrangler`, `dist`, `widgets/dist`. Renamed to learn-mcp-step-13 everywhere (Worker, D1 name, scripts, McpServer name, CIMD User-Agent, BETTER_AUTH_URL, queue names, local database names, Hyperdrive name in `db/app-role.ts`, lockfile). `compatibility_date` stays 2026-11-30 (today in UTC). Durable Object `UserState` keeps tag `v1`. Same Hyperdrive configs and KV as steps 08 to 12; no Neon change (latest migration 0011 on both databases). CI: `.github/workflows/step-13.yml`. Typecheck clean, 240 tests pass, `npm run eval:retrieval` passes.
- Stable Worker, 2026-11-30: the free plan's 10 D1 databases were all used (steps 04 to 13), so Muhammad chose ONE Worker from step 13 to step 20 (DISCUSSION.md). Deleted the empty `learn-mcp-step-13-auth` and the unused `learn-mcp-step-13-order-imports` queues (all made minutes earlier, never used). Renamed everything Worker-facing to `stockroom-mcp` (Worker, BETTER_AUTH_URL, D1 name, queue names, scripts, McpServer name, CIMD User-Agent, package name). D1 `stockroom-mcp-auth` (6b3f8f2e-8dfb-43dc-bd93-0b9a5413efec) created and migrated (3 migrations); `user`, `organization`, `account`, `member` and `tenant` rows copied from `learn-mcp-step-12-auth` (read-only export, temp files deleted): Alpha Distributors (shared) and Indus Retail (dedicated, HYPERDRIVE_INDUS). Queues `stockroom-mcp-order-imports` and `-dlq` exist. Typecheck clean, 240 tests pass.
- Rules for this Worker from now on: never replace `stockroom-mcp-auth` or `BETTER_AUTH_SECRET` (set once at the first deploy); Durable Object migration tags only grow (v1 now); each step's copy keeps the name `stockroom-mcp`; Workflow names are account-wide, so they carry the Worker's name too.
- Prompt 2 (plan), 2026-11-30: plan and decisions in DISCUSSION.md; Muhammad took all my picks ("your plan go").
- Prompt 3 (the Workflow), 2026-11-30: `db/migrations/0012_sales_reports.sql` (additive): `reports` table (run ID, starter, period, stage, progress, summary, approver, reason), one open report per company and period (partial unique index), forced row-level security, no DELETE. Applied to the local dev and Indus dev databases only; NOT to Neon yet. `src/sales-report.ts`: `SalesReportWorkflow` with steps `totals by month`, `top products`, `top customers` (the same queries as get_sales_summary), `save draft`; each step re-checks the starter in D1 and writes its name as progress; 3 retries 10 s apart doubling, 2-minute timeout; a step that keeps failing or a refusal closes the report as `failed` or `refused` with a reason. `wrangler.jsonc`: Workflow `stockroom-mcp-sales-report` bound as `SALES_REPORT`. `test/sales-report.test.ts` (6, real local Workflows engine via `introspectWorkflowInstance`): draft matches a direct SQL total, a step failing twice is retried and finishes, failing every time closes as failed, removed starter = refused, forged params can't touch another company's report, dedicated company stays in its own database. Checked the removed-starter test fails when the re-check is taken out. `test/data-matrix.test.ts` updated (17 tables, grants). 246 tests pass.
- Prompt 4 (the tools), 2026-11-30: `start_sales_report` (any member; `year_ending` YYYY-MM, default this month = the 12 months ending then; records the report row FIRST, then creates the run with the tenant envelope as params; an open report for the same company and year is handed back instead of a second run, guarded by the database; a run that can't be created closes the report as failed) and `get_report_status` (read only; the starter and the company's admins can see a report; stage, progress, reason, Cloudflare's run status while open, and once ready the totals, 12 months and top 5 products and customers; the same words for "no such run", "another company's" and "a colleague's"). `src/sales-report.ts`: `reportPeriod`, `startReport`, `findReport`. `test/report-tools.test.ts` (6) through /mcp; `start_sales_report` added to the write-limit guard and the tools/list hints test. 252 tests pass.
