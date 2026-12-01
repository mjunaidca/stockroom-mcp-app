# Step 17 notes

Live `/mcp` URL: https://stockroom-mcp.mjunaidca.workers.dev/mcp

From step 13 to step 20 every step deploys to this one stable Worker.

## In my words

**Done when:** every push runs the tests in CI (including the cross-tenant suite), a script measures whether Claude picks the right tool for 30 realistic requests, and any live tool call can be followed through Neon, the queue and the Workflow in the Cloudflare dashboard.

**What I learned:** I learned about tracing and evals care.

_(Lines marked ✍ drafted by Claude from our sessions at Muhammad's request, 2026-12-02; his own words are unmarked.)_

- ✍ Tests prove the code; evals prove the model picks the right tool; both run before a release, and a changed tool description means the eval runs again.
- ✍ A trace shows where time goes: most of a tool call was two Neon connections, which led to one transaction per request in step 19.

## Local setup

- Local Postgres 17 with pgvector. Databases `stockroom_step17_dev`, `stockroom_step17_indus_dev` (cloned from step 16's with `createdb -T`, so they have the seed data and migrations up to 0016), and `stockroom_step17_test`, `stockroom_step17_indus_test` for the tests.
- `.env`, `.env.neon`, `.dev.vars`: all git-ignored, copied from step 16 (local database names changed to `step17`). `.env.neon` points at the same Neon databases as steps 13 to 16.
- `npm run db:migrate:all && npm run db:app-role && npm run db:migrate:local`, then `npm test` and `npm run dev`.
- **Do not run `npm run db:app-role:neon`.** It resets the `stockroom_app` password the shared Hyperdrive configs hold and would cut steps 07 to 12 off.

## Progress

- Prompt 1 (copy), 2026-12-01: copied step 16 at tag `step-16-done` (c62e466) with `git archive`, skipping README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, the screenshots, env files, `node_modules`, `.wrangler`, `dist`. Kept SECURITY.md and TENANCY.md (living documents). The README's new Worker (`learn-mcp-step-17`) and new Neon branch are superseded by the standing decision that steps 13 to 20 deploy to `stockroom-mcp` and share its D1, queues, Workflow and Neon databases (migrations stay additive; latest is 0016 on both). Renamed only the local database names (`step16` to `step17`) and the package description. `compatibility_date` stays `2026-11-30`. CI: `.github/workflows/step-17.yml` (also fixes step 16's watch path, which named `step-15.yml`). Typecheck clean, 361 tests pass, `npm run eval:retrieval` passes.
- Prompt 3 (tests), 2026-12-01: three gaps from TESTING.md closed. `test/contract.test.ts` (8): rules every tool follows (description of 150+ characters, all four annotations and consistent, destructive tools take a confirmation, an output schema, every input bounded, no company or user ID as input) and a recorded copy of everything the model reads (`test/__snapshots__/tools.json`); proven to fail on a reworded description; accept new wording with `npm run test:update` after running the eval. `npm test` now runs through `test/run.ts`: hides exactly the 13 runtime lines tests cause on purpose (listed with their tests) and fails the run on any other uncaught exception, proven by removing one from the list (`npm run test:raw` shows everything). `npm run coverage` (Istanbul, a report, no threshold): 91% statements, 84% branches. The one hole that mattered: `src/auth/options.ts` at 40%, because tests mint tokens directly and never run the sign-in pages, so the logic that decides which company a token carries had never run in a test. Moved into `src/auth/company-choice.ts` (pure, same behaviour) with `test/company-choice.test.ts` (7). Also fixed the Vite warning about imports without `.ts`. 376 tests pass, typecheck clean.
- Prompt 4 (eval), 2026-12-01: `evals/cases.json` (30 cases: 20 single requests, 10 conversations of 2 to 4 turns; each turn names the right tools and, where it matters, a wrong one to avoid), `evals/run.ts` (`npm run evals`: Claude Code headless as the MCP client, coding tools off, only our server, a neutral system prompt that names no tool, run from an empty folder; 3 runs per case, pass at 2 of 3; records the model's reply when a turn fails), `evals/README.md` (setup), `evals/manual-pass.md` (10 cases for claude.ai, Desktop and ChatGPT, done after the prompt 6 deploy). Baseline: **30/30 pass, every case 3 of 3, Sonnet 5.5, about $1.80 of subscription usage** (`evals/results/2026-12-01-11-45-claude-sonnet-5-5.md`). Debugging on the way: a first run scored 26/30 because the sign-in created a new empty local company; the recorded replies ("the draft is empty", "no frying products") showed the model was right and the fixtures were wrong. Local only: demo sales and alpha policies copied into that company, a test member `sana@example.com` added. Finding: Sonnet picks `list_recent_events` for "anything new?" every time; ChatGPT did not, live. So the gap is the client's model, which only the manual pass measures.
- Prompt 5 (observability), 2026-12-01: `src/telemetry.ts` wraps every tool first and writes one JSON line per call (tool, orgId, userId, requestId, client, durationMs, outcome, errorType, argNames; info, warn or error by outcome) inside a `tool <name>` span. `src/spans.ts` adds spans around each Neon transaction, queue send, Workflow start and queue batch (OpenTelemetry attribute names); a `queue_batch` line lists the requestIds in each batch. `wrangler.jsonc`: Workers Logs and traces on at 100%, and `redact_query_string` (OAuth sign-in URLs carry one-time codes). `test/telemetry.test.ts` (4): exact fields, levels, and a full call leaks no value, email, token or secret. `OBSERVABILITY.md`: where to look for each kind of complaint, joined by requestId. Checked on the local server: a real `get_sales_summary` call gave `tool get_sales_summary` (32 ms) with `neon transaction` (30 ms) and one tool line. 380 tests pass, typecheck clean.
- Prompt 6 (CI and deploy), 2026-12-01: CI (`.github/workflows/step-17.yml`) runs every test, the cross-tenant suite included, and the retrieval set on every push; green on every step-17 push. The eval stays a laptop run (a GitHub button would need a local server, a database and a signed-in Claude Code in CI). Deployed `stockroom-mcp` version 9a5aeeb8 (no secrets, no migrations). Checked: `/mcp` without a token is 401 here and on steps 07 to 12; protected resource metadata unchanged.
- Live check, 2026-12-01: manual pass (`evals/manual-pass.md`): Claude case 1, ChatGPT cases 1 and 3, all pass; ChatGPT now answers "Anything new in Stockroom?" from `list_recent_events` (in step 16 it used `list_orders`). Screenshots: `claude.png`, `chatgpt.png`, `trace.png` (a live `add_to_order_draft` call: `tool add_to_order_draft` 311 ms → the write-limit Durable Object (`spendWriteToken`) → `postgresql read-only transaction` (connect 109 ms) → the draft Durable Object → `postgresql neon transaction` (connect 128 ms)). Finding from the trace: most of the tool's time is two Neon connections (each `forTenant` opens its own); one connection per request would roughly halve it. Noted for step 18 (production performance), not changed here.

## Backlog (carried over from step 16, not step 17 work)

- `prepare_order` and the order form have no delivery-note field (the injected note is only proven in tests).
- Consent-page tick boxes for the three scopes.
- Webhook DNS rebinding (R8, accepted risk): our own DNS check.
- A sweep for events whose queue send failed.
- An `audit_log` retention job (needs the owner role; the Worker can't delete).
- The 12 expected but noisy test errors (`vitest.config.ts`).
- Live finding: ChatGPT answers "anything new?" with `list_orders`, not `list_recent_events`. A ready-made first eval case.

## Screenshots

- `ci.png`: the step's CI run passing on GitHub (tests, cross-tenant suite, retrieval set). `evals.png`: the behavioural eval results (every case passing). Both added 2026-12-02, next to `trace.png`.
