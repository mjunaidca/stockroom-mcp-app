Live MCP URL: https://learn-mcp-step-06.mjunaidca.workers.dev/mcp

> **Retired on 2026-12-01.** The `learn-mcp-step-06` Worker and its auth database `learn-mcp-step-06-auth` were deleted because the Cloudflare free plan allows 10 D1 databases and one auth database per step had reached that limit (decision in step 18's DISCUSSION.md). The URL above no longer answers. The D1 export is kept off the repo, on Muhammad's laptop, at `~/stockroom-backups/d1-2026-12-01/learn-mcp-step-06-auth.sql` (it holds accounts, so it is not committed). Everything this step built still runs on the live server `https://stockroom-mcp.mjunaidca.workers.dev/mcp` (steps 13 to 20 ship there), and this step's code is unchanged at its `step-06-done` tag.

# Step 06 notes: production data tools on Neon

The Step 05 sales server, made ready for paying customers. The Worker now reaches Neon only through Cloudflare Hyperdrive, as a least-privilege role (`stockroom_app`). Row-level security is forced on every company table. There are three new tools: `list_orders` (filters and cursor paging), `get_sales_summary` (totals by month, product or customer) and `create_order` (validated, one transaction). A data matrix proves the companies stay apart.


## In my words

_Drafted by Claude from our sessions, at Muhammad's request (2026-12-02); edit any line you'd say differently._

**Done when:** orders can be listed page by page and created safely through Hyperdrive, with row-level security forced on every table so one company can never read or write another's rows.

**What I learned:**
- Row-level security puts the company check inside the database, a second guard behind the code's own filter.
- The company is set per transaction (set_config with true) because pooled connections are shared between companies.
- Writes need a transaction and a duplicate check, so a retried call doesn't create the order twice.

## Progress

- Prompt 1 (2026-11-28): copied Step 05 (without its README, my per-step files, `node_modules/`, `.wrangler/`, `dist/` and `.dev.vars`). Renamed everything to `learn-mcp-step-06`. The copied tests passed (31).
- Prompts 2 to 6 (2026-11-28): built by Claude against the local Postgres 17 while I was on chat only. 59 tests pass, and typecheck and build pass. My choices A to D are recorded in DISCUSSION.md.
- Choices (2026-11-28): I kept Claude's picks A1 B1 C1 D1 (see DISCUSSION.md).
- Prompt 7 (2026-11-28): deployed. Neon is a temporary account: database `s6` (PostgreSQL 18.7), with one branch only, so there are no separate `step-06` and `dev` branches. Migrations 0001 to 0006 were applied as `neondb_owner`. `stockroom_app` was checked on Neon: no BYPASSRLS, not in `neon_superuser`, and 0 orders visible with no company set. The Hyperdrive config `learn-mcp-step-06-sales` connects as `stockroom_app` to the direct address, with caching disabled (checked with `wrangler hyperdrive get`). D1 `learn-mcp-step-06-auth` is migrated, with a new `BETTER_AUTH_SECRET`.
- Found on Neon: `neondb_owner` HAS `rolbypassrls = true` on this project, so the owner skips RLS on Neon and only the connector is held to it. That is the reason the Worker never uses the owner.
- 2026-11-29: carried over Step 05's last change, made after its commit (the staging.flat_sales description now explains 324 vs 330 rows). Redeployed as version ca6c3e60. Every other copied file matches the committed Step 05.
- 2026-11-29: seeded my company (XxlZv6NcHQeQ3w92KTcJnT9cWg2BBdyM, 170 orders), checked as stockroom_app. Claude works (claude-paging.png). ChatGPT's first sign-in failed with `invalid_client: Failed to fetch metadata document`: the Worker's fetch of https://chatgpt.com/oauth/client.json failed once (no detail was logged, so the cause is unknown; Step 04 saw chatgpt.com refuse local fetches with a 403 bot challenge). A minute later the same fetch worked and ChatGPT's client is now stored in D1. I added a log line (status, server, cf-mitigated) to `src/auth/client-allowlist.ts` for the next time, and redeployed as version 353de187.
- 2026-11-29: the real cause of the ChatGPT failure. chatgpt.com serves its client document with max-age=300 and an ETag. After 5 minutes Better Auth's CIMD plugin re-checks it and gets 304 Not Modified, and our fetcher refused every 3xx as a redirect. Now only 301/302/303/307/308 are refused. Two tests were added (61 pass), deployed as version 32626bb9, and sign-in was checked again past the 5-minute window (302 both times). BOOTCAMP-FEEDBACK #7. Steps 04 and 05 share the bug (left as they are, graded).
- Tested 2026-11-29. **Claude:** paging (claude-paging.png); created SO-1171; asked to record the same Al-Noor order again, it got SO-1172 back with duplicate: true and nothing was saved twice (claude.png). **ChatGPT:** described the schema (chatgpt-schema.png), paged two pages and recorded SO-1172, 11,870 PKR at today's list prices (chatgpt.png). The duplicate guard worked across clients: ChatGPT's order was recognised when Claude asked for the same one.
- Still to do: review, commit, tag step-06-done.

## What changed from Step 05

| Path | What it is |
| --- | --- |
| `db/migrations/0005_app_role.sql` | The connector role `stockroom_app` (NOLOGIN, made in SQL, not the Neon console). SELECT on the sales tables and `staging.flat_sales`, INSERT on `orders` and `order_items` only. No TRUNCATE for anyone. Adds `orders.created_by` and `created_at` |
| `db/migrations/0006_row_level_security.sql` | ENABLE and FORCE row-level security on all ten company tables. One policy per table, with `USING` and `WITH CHECK` on `current_setting('app.tenant_id', true)` |
| `db/app-role.ts` | Lets `stockroom_app` log in. Locally that means no password. On Neon it sets a random password and writes `APP_DATABASE_URL` to `.env.neon`, printing it nowhere |
| `db/demo.ts` | The seed now copies one company at a time (read as the demo company, write as yours), so it works even when the owner role is held to row-level security |
| `src/db.ts` | `forTenant(orgId, "read" \| "write", fn)`: the only place that sets the company. It runs `BEGIN [READ ONLY]` and `set_config('app.tenant_id', $1, true)` plus a 5 s statement timeout, then the work, then COMMIT or ROLLBACK. Logs carry error codes only |
| `src/orders.ts` | The three new tools' SQL. Keyset cursor (date, id), with a fingerprint of the filters. The summary reuses Step 05's question queries. `create_order` takes a per-company lock, copies list prices, and has a 10-minute duplicate guard |
| `test/data-matrix.test.ts` | Book lesson 19.12: tables, writes, one pooled connection, roles, and every tool (with the query check) |
| `test/orders.test.ts` | Paging, summaries and `create_order` |
| `.env` / `.env.example` | `OWNER_DATABASE_URL` for the db scripts. It is now separate from `.dev.vars`, so the Worker never holds the owner's address |

## How to run it locally

```bash
createdb stockroom_step06_dev && createdb stockroom_step06_test   # once (done on this Mac)
cp .env.example .env                 # OWNER_DATABASE_URL = local stockroom_step06_dev
npm run db:migrate                   # 0001 to 0006, as the owner
npm run db:app-role                  # lets stockroom_app log in (local: no password)
npm test                             # rebuilds stockroom_step06_test, 59 tests
npm run dev                          # Worker on :8787; Hyperdrive's localConnectionString -> local Postgres as stockroom_app
```

Step 05 keeps its own `stockroom_dev` and `stockroom_test`. The role `stockroom_app` belongs to the whole Postgres server, so both step 06 databases share it.

## The planted bugs (prompt 6)

Each bug was planted, the tests were run, and the bug was removed. Results from 2026-11-28:

| Planted bug | What caught it | What did not |
| --- | --- | --- |
| 1. `best_customers` with no `o.org_id = $1` (it still passes `$1`) | Only the **query check** (group 5): `expected ... to match /org_id = $1/`. 1 failure | The data matrix and every other test: row-level security still hid company B, so the answer was right. This is the book's bug 3 |
| 2. The `orders` policy with `WITH CHECK (true)` (as migration 0007) | Group 2: an order written for another company ran. Group 4: the policy check found `true`. 2 failures | |
| 3. `get_sales_summary`'s grouped query on its own connection, outside `forTenant` | Group 5: A's summary didn't show A's own marker (it failed closed and came back empty). Also `orders.test.ts`: totals of 0. 4 failures | Nothing leaked: with no company set, row-level security returns no rows |
| (README's version of 2) a `FOR ALL` policy with no `WITH CHECK` | Not a bug: Postgres reuses `USING` for writes, so the insert was refused. Checked in a scratch database | See BOOTCAMP-FEEDBACK #2 |

The lesson from bug 1: row-level security makes a forgotten filter invisible to every data test. Only a check on the SQL itself finds it.

## Deploy (prompt 7, needs me)

See the list Claude posted in the thread. In short: Neon project and branches, `.env.neon`, `npm run db:migrate:neon`, `npm run db:app-role:neon`, `wrangler hyperdrive create ... --caching-disabled`, `wrangler d1 create`, `npm run db:migrate:remote`, `wrangler secret put BETTER_AUTH_SECRET`, the deploy, the seed, then tests in Claude and ChatGPT.
