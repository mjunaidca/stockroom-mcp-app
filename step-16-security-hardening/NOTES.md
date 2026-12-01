# Step 16 notes

Live `/mcp` URL: https://stockroom-mcp.mjunaidca.workers.dev/mcp

From step 13 to step 20 every step deploys to this one stable Worker.

## In my words

**Done when:** (Muhammad writes this)

**What I learned:** (Muhammad writes three lines at the end)

## Local setup

- Local Postgres 17 with pgvector. Databases `stockroom_step16_dev`, `stockroom_step16_indus_dev` (cloned from step 15's with `createdb -T`, so they have the seed data and migrations up to 0014), and `stockroom_step16_test`, `stockroom_step16_indus_test` for the tests.
- `.env`, `.env.neon`, `.dev.vars`: all git-ignored, copied from step 15 (local database names changed to `step16`). `.env.neon` points at the same Neon databases as steps 13 to 15.
- `npm run db:migrate:all && npm run db:app-role && npm run db:migrate:local`, then `npm test` and `npm run dev`.
- **Do not run `npm run db:app-role:neon`.** It resets the `stockroom_app` password the shared Hyperdrive configs hold and would cut steps 07 to 12 off.

## Progress

- Prompt 1 (copy), 2026-12-01: copied step 15 at tag `step-15-done` (b169962) with `git archive`, skipping README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, DEFENCE-CUES, the screenshot, env files, `node_modules`, `.wrangler`, `dist`. Kept TENANCY.md (a living document). The README's prompt asks for a `learn-mcp-step-16` Worker and a new Neon branch; both are superseded by the standing decision that steps 13 to 20 deploy to the one stable Worker `stockroom-mcp` and share its D1, queues, Workflow and Neon databases (migrations stay additive; latest is 0014 on both). Renamed only the local database names (`step15` to `step16`) and the package description. `compatibility_date` stays `2026-11-30` (the pinned local runtime refuses newer). CI: `.github/workflows/step-16.yml`. Typecheck clean, 312 tests pass, `npm run eval:retrieval` passes.
- Before prompt 2, 2026-12-01: an outside review of steps 14 and 15 (DISCUSSION.md). Split `src/index.ts` (1,750 lines) into `src/tools/` modules, one per area: a pure move, same 29 tools in the same order, 312 tests pass. Report refusals now end the Workflow run normally with outcome `refused` instead of throwing (the run was recorded as errored and every test run printed the throw); only real failures still throw. ChatGPT check of steps 14 and 15 pending (Muhammad).
- Prompt 2 (threat model), 2026-12-01: `SECURITY.md`: assets, seven attackers, every way in, the controls already in place with their tests, twelve risks ranked (R1 destructive actions with no confirmation, R2 outsider text reaching an admin's model unmarked, R3 no per-tool scopes, R4 the consent page can be framed, ...), and three decisions for later prompts. No code changed. Read: the MCP security best practices and authorization security considerations pages (neither mentions elicitation or `requestState`; rate limiting appears only as a side effect of token passthrough).
- Prompt 3 (tokens and permissions), 2026-12-01: three OAuth scopes by power (`src/scopes.ts`, Muhammad's pick): issued by Better Auth (`src/auth/options.ts`, shown on the consent page), published as `scopes_supported`, enforced per tool through the SDK's `scopeChallenge` (one rule: admin tools need admin, read-only tools read, the rest write) and per extension method; a missing scope is HTTP 403 `insufficient_scope` naming it. Origin allowlist on `/mcp` (no Origin, claude.ai, chatgpt.com, our host; localhost only in dev), checked before the token. `public/_headers`: anti-framing and other security headers on every page. Tests: `test/scopes.test.ts` (13). 325 tests pass, typecheck clean. **After the deploy, Claude and ChatGPT must reconnect once** (old tokens have no stockroom scope).
- Prompt 4 (confirmations), 2026-12-01: `src/confirm.ts` asks before seven tools (Muhammad's picks: graded by harm; a new `CONFIRM_KEY` secret; the two-call fallback). Typed: `remove_member` (the email), `remove_policy_document` and `add_policy_document` when it replaces (the id), `update_company_playbook` (REPLACE), `approve_report` (the report's last month). Yes/no: `update_company_settings`, `clear_order_draft`. Built on the SDK's `inputRequired`, `inputResponse` and `createRequestStateCodec` (HMAC, bound to company and person, 5 minutes); the codec is the server's `requestState.verify`, so a bad state is refused (-32602) before any tool runs. Tests: `test/confirm.test.ts` (14), plus `callConfirmed` in `test/helpers.ts` for older tests. 339 tests pass. **Deploy needs `CONFIRM_KEY`** (`openssl rand -base64 48 | npx wrangler secret put CONFIRM_KEY`; the value is never shown).
