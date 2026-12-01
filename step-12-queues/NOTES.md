# Step 12 notes

Live `/mcp` URL: https://learn-mcp-step-12.mjunaidca.workers.dev/mcp

> **Retired on 2026-12-01.** The `learn-mcp-step-12` Worker and its auth database `learn-mcp-step-12-auth` were deleted because the Cloudflare free plan allows 10 D1 databases and one auth database per step had reached that limit (decision in step 18's DISCUSSION.md). The URL above no longer answers. The D1 export is kept off the repo, on Muhammad's laptop, at `~/stockroom-backups/d1-2026-12-01/learn-mcp-step-12-auth.sql` (it holds accounts, so it is not committed). Everything this step built still runs on the live server `https://stockroom-mcp.mjunaidca.workers.dev/mcp` (steps 13 to 20 ship there), and this step's code is unchanged at its `step-12-done` tag.

## In my words

**Done when:** now the businesses can bring old CSVs and get them processed in the new system.

**What I learned:**

- what queues are
- how to use Cloudflare Queues
- the designs and problems around queues, and how to implement them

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
- Prompt 5 (the consumer), 2026-11-30: `src/import-consumer.ts` + `queue()` in `src/index.ts`. Per envelope: re-check membership and admin role in D1 (`currentTenant`, new in `src/tenant.ts`, now also used by `resolveTenant`); import must belong to this company and person (RLS + started_by); a stopped import stays stopped; each order behind a SAVEPOINT in one transaction; `INSERT ... ON CONFLICT (org_id, source_ref) DO NOTHING` with the file's prices; one outcome per order; `ack()` per envelope after commit; database errors `retry({ delaySeconds: 30 x attempts })`. DLQ consumer (`recordGaveUp`, routed by `tenantRoute`) marks leftovers failed, writes no orders. `test/import-consumer.test.ts` (11): saved whole with file prices, unknown customer/SKU fail; same envelope twice (in sequence and at the same moment) and same file twice = no duplicate; demoted and removed mid-import = rest refused; stays stopped after re-promotion; forged envelope can't write into another company; dedicated company lands in its own database; retry delays 30 s then 90 s; DLQ finishes the import. Checked the authority tests fail when the re-check is removed (3 fail). Tests call the consumer function directly; real queue delivery is checked after deploy. 236 tests pass.
- Prompt 6 (`get_import_status`), 2026-11-30: `importStatus` in `src/imports.ts` (counts from `import_outcomes` every time; state in_progress / finished / stopped; failures grouped into kinds plus the first 10 examples with row numbers) and the read-only tool. Only imports the caller started, in this company; unknown, another person's and another company's import all get the same "no import" words. Leave out `import_id` for the latest. 4 tests added to `test/import-consumer.test.ts`. `sample-import.csv` for the live test: 11 rows, 9 orders, 5 good and 4 bad (unknown customer, SKU typo, impossible date, zero quantity). 240 tests pass.
- Deploy, 2026-11-30 (his "commit and deploy"): Neon 0011 applied to both databases (shared step-07 branch and stockroom-indus) with `npm run db:migrate:all:neon`. Deployed with a fresh `BETTER_AUTH_SECRET` (secrets file in the scratchpad, deleted), version 57ea2308; Cloudflare lists the Worker as producer and consumer of `learn-mcp-step-12-order-imports` and consumer of the DLQ. Steps 07 to 12 all answer: `/mcp` 401 without a token, protected-resource metadata 200.
- Live test in Claude (Alpha), 2026-11-30: `sample-import.csv` imported, import 1: 5 imported, 4 failed with the expected reasons (unknown customer, OIL-CAN-50, 2024-02-30, quantity 0). The live log shows the real queue delivery: `import_started`, then `import_envelope_saved` (import 1, envelope 1, imported 5). `list_orders` shows INV-2024-0301 as SO-1172 with the file's prices (20 x 1,300 + 6 x 2,450 = 40,700). Screenshots `claude.png` (import and status) and `claude-orders.png` (the imported order).
- ChatGPT: skipped at Muhammad's choice (2026-11-30). Not tested in ChatGPT for this step.

## Looking ahead: file uploads

Today the CSV travels as text inside the tool call, so it passes through the model's context (about 15,000 tokens for 1,000 rows), which is why the limit is 1,000 rows and 100 KB. MCP's File Uploads extension (an experimental draft) would let the server hand the client an upload target, a pre-signed URL, so the file goes straight to us. `bulk_import_orders` would then take a file reference instead of text: the client uploads to Cloudflare R2 under `org:<orgId>:imports:<importId>.csv` (the key built with `tenantKey`), the tool reads the file from R2, and everything after that (grouping, envelopes, consumer, status) stays the same. The row limit could then grow to what one consumer run can handle, not what a chat can paste.

## Handover to Step 13

- Queues are named per step (`learn-mcp-step-12-order-imports`, `-dlq`); step 13 must create its own, because a queue has one consumer Worker.
- `currentTenant(orgId, userId, requestId)` in `src/tenant.ts` is the "authority now" check for any background work; `tenantRoute(orgId)` routes work that has no person behind it.
- New write tools must be added to the sample map in `test/write-limit.test.ts`; consumers bypass the limiter, so they re-check D1 themselves.
- Latest Neon migration: `0011_order_imports.sql` (on both databases).

## Screenshots

- `chatgpt.png` (2026-12-02): ChatGPT, a bulk import of 9 orders (7 queued, 2 rejected at once: an invalid date and a zero quantity), then its status: finished, 5 imported, 4 failed. Taken on the live `stockroom-mcp` server on 2026-12-02 (this step's own Worker was retired or replaced; its features run there).
