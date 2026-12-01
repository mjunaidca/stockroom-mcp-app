# Step 07 notes

Live `/mcp` URL: https://learn-mcp-step-07.mjunaidca.workers.dev/mcp

> **Retired on 2026-12-01.** The `learn-mcp-step-07` Worker and its auth database `learn-mcp-step-07-auth` were deleted because the Cloudflare free plan allows 10 D1 databases and one auth database per step had reached that limit (decision in step 18's DISCUSSION.md). The URL above no longer answers. The D1 export is kept off the repo, on Muhammad's laptop, at `~/stockroom-backups/d1-2026-12-01/learn-mcp-step-07-auth.sql` (it holds accounts, so it is not committed). Everything this step built still runs on the live server `https://stockroom-mcp.mjunaidca.workers.dev/mcp` (steps 13 to 20 ship there), and this step's code is unchanged at its `step-07-done` tag.


## In my words

_Drafted by Claude from our sessions, at Muhammad's request (2026-12-02); edit any line you'd say differently._

**Done when:** many companies use one server, small ones in a shared database and an enterprise one (Indus) in its own, and a cross-tenant test suite proves none can see another's data.

**What I learned:**
- The company comes only from the verified token, resolved once per request; no tool ever takes a company ID.
- Tiers (shared vs dedicated database) are a routing decision in one place; tools never know which they got.
- Everything that names data (KV keys, logs, objects) starts with the company, built by one helper.

## Local setup

- Local Postgres 17 (Homebrew; start it with `LC_ALL=en_US.UTF-8`), databases `stockroom_step07_dev` and `stockroom_step07_test`.
- `.env` holds `OWNER_DATABASE_URL` for the db scripts; `.dev.vars` holds `BETTER_AUTH_SECRET` and `BETTER_AUTH_URL`. Both are git-ignored.
- `npm run db:migrate && npm run db:app-role && npm run db:migrate:local`, then `npm test` and `npm run dev`.

## Progress

- Prompt 1 (copy): copied from step 06, renamed to learn-mcp-step-07 (Worker, D1 name, scripts, McpServer name, CIMD User-Agent, BETTER_AUTH_URL, local DB names). D1 and Hyperdrive ids are placeholders until the Cloudflare resources exist. 61 tests pass.
- Prompt 1 (Neon and Cloudflare): Neon branch `step-07` (endpoint ep-sweet-mud, database `s6` copied from Step 06, migrations 0001-0006 already there). `npm run db:app-role:neon` gave `stockroom_app` a new password on this branch only. D1 `learn-mcp-step-07-auth` (eebb8eb8-a280-42cd-b63a-64bdaf3f66f5) migrated remotely. Hyperdrive `learn-mcp-step-07-sales` (0ea57b7041f04486a6f368fc0f932459), caching disabled, as stockroom_app on the direct host. `BETTER_AUTH_SECRET` is set at first deploy.
- Prompt 3 (tenant context): `src/tenant.ts` resolves `{ orgId, userId, role, tier, hyperdriveBinding, requestId }` once per /mcp request (one D1 query: member LEFT JOIN tenant), replacing `src/auth/caller.ts`. D1 migration `0003_tenant.sql` adds the tenant registry (backfilled as shared; new companies registered by the sign-up hook and `afterCreateOrganization`). Helpers `tenantKey`, `tenantObjectName`, `TenantEnvelope`/`toEnvelope`, `logEvent`. Tests in `test/tenancy/` (context and helpers). 76 tests pass. A test caught a CHECK hole: `GLOB` on NULL passes a CHECK, so a dedicated row without a binding slipped in; fixed with `IS NOT NULL`.
- Prompt 4 (tenant router): `forTenant(tenant, ...)` in `src/db.ts` picks the database: shared tier uses `HYPERDRIVE`, dedicated uses `HYPERDRIVE_<NAME>` from the D1 registry; an unknown binding throws `TenantRoutingError` (never falls back to shared). The dedicated database still gets `set_config` + RLS. Data functions take the tenant, not an org id. `db/targets.ts`: every `OWNER_DATABASE_URL[_<NAME>]` is a database; `npm run db:migrate` (alias `db:migrate:all`) migrates all, stopping at the first failure; `db:app-role` and `db:seed` take `--db indus`. Demo enterprise company: Indus Retail, binding `HYPERDRIVE_INDUS`, local DBs `stockroom_step07_indus_dev`/`_test`. `test/tenancy/router.test.ts`. 81 tests pass.
- Prompt 4 (Neon and Cloudflare): Indus Retail's own Neon project `stockroom-indus` (us-east-1, endpoint ep-little-queen, database `stockroom-indus`), migrated by `npm run db:migrate:neon` with the shared branch; its own `stockroom_app` password (`npm run db:app-role:neon -- --db indus`, `APP_DATABASE_URL_INDUS` in .env.neon). Hyperdrive `learn-mcp-step-07-indus` (87424ae8839548bc8062064a4bb70148), caching disabled. Lesson learned on the way: a second database on the same Neon branch shares the server's roles, so resetting the connector password there would have broken the shared Hyperdrive config.
- Prompt 5 (company tools): `list_my_companies` (no company IDs in the answer; says to reconnect to switch), `get_company_settings`, `update_company_settings` (admin; Postgres migration `0007_company_settings.sql` under forced RLS in whichever database the company lives in; cached in KV `SETTINGS_CACHE` at `org:<orgId>:settings`, deleted on update, TTL 300 s), `invite_member` (admin; Better Auth invitation row via `auth.$context` adapter, returns `/accept-invitation?id=...`, 48 h, re-invite replaces), `remove_member` (admin; refuses the only admin; next call 403). New page `web/pages/AcceptInvitation.tsx`. `create_order` now flags `large_order` from the company's threshold. KV namespace `learn-mcp-step-07-settings` (18d43cc85e734c2ba06ab2536ca83a1e). 0007 applied to both Neon databases. 96 tests pass.
- Prompt 6 (optional SSO): skipped by Muhammad's choice (needs an identity provider account; Steps 8 and 16 don't depend on it).
- Prompt 7 (cross-tenant suite): `test/tenancy/cross-tenant.test.ts` (Alpha shared vs Indus dedicated, both directions, every tool, cursor replay, KV poison, resource URIs, WHERE stripped from the SQL by a spy, forged and malformed tokens, removal). Results table in TENANCY.md section 4. 106 tests pass (45 in test/tenancy).
- Prompt 8: deployed 2026-11-29, version 92a6cdd5-0fd0-48f7-a7c4-1cab151fa5ee (remote D1 0003 applied, new BETTER_AUTH_SECRET). Live smoke: /mcp 401 with resource metadata, CIMD advertised, accept page 200.
- Live test 2026-11-29: ChatGPT connected as +indus (Indus Retail, admin); Claude invited +indus to Alpha; invite accepted (picker shows both). Saved chatgpt-indus-company.png, claude-invite.png, company-picker.png. Still need claude.png/chatgpt.png (best customer + other company's order refused), member refusal, removal.
- Bug found in the live test (2026-11-29): choosing a second company in the picker looped back to the picker in ChatGPT. Cause: the Better Auth client adds the signed OAuth request to every POST on the page, and set-active refreshes the session cookie, so oauth-provider's after-hook re-ran authorize (not a continuation) and answered `{redirect: /select-company}`; the client's redirect plugin navigated there and cancelled our `oauth2/continue` (wall time 21 ms, outcome canceled in `wrangler tail`). Locally continue won the race; live, set-active took 1.6 s. Fix: `web/pages/SelectCompany.tsx` calls set-active with a plain fetch (no signed request), then continue. Verified locally; redeployed as version 61609aae. The same latent bug is in steps 04 to 06 (only visible with 2+ companies).
- A stray `\` in an email is refused by the browser before it reaches the server (not a bug).
- Live test PASSED in Claude and ChatGPT (2026-11-29): `claude.png` (Alpha's best customer, SO-6001 not found), `chatgpt.png` (Indus's best customer, SO-5001 not found), plus `chatgpt-indus-company.png`, `claude-invite.png`, `company-picker.png`, `chatgpt-member-refused.png`. Results table in TENANCY.md.
- Redeployed as version 4cd5cc76: the CIMD fetcher no longer logs a 304 (cached copy still valid) as a failed fetch.
