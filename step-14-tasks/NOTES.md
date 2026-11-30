# Step 14 notes

Live `/mcp` URL: https://stockroom-mcp.mjunaidca.workers.dev/mcp

From step 13 to step 20 every step deploys to this one stable Worker.

## In my words

**Done when:**

**What I learned:**

-
-
-

## Local setup

- Local Postgres 17 with pgvector. Databases `stockroom_step14_dev`, `stockroom_step14_test`, `stockroom_step14_indus_dev`, `stockroom_step14_indus_test`.
- `.env` (local owner URLs + Workers AI token), `.env.neon` (same Neon databases as step 13: shared = branch `step-07` database `s6`, Indus = project `stockroom-indus`), `.dev.vars`. All git-ignored, copied from step 13.
- `npm run db:migrate:all && npm run db:app-role && npm run db:migrate:local`, then `npm test` and `npm run dev`.
- **Do not run `npm run db:app-role:neon`.** It resets the `stockroom_app` password the shared Hyperdrive configs hold and would cut steps 07 to 12 off.

## Progress

- Prompt 1 (copy), 2026-12-01: copied step 13 at tag `step-13-done` (3972460) with `git archive`, skipping README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, DEFENCE-CUES, screenshots, env files, `node_modules`, `.wrangler`, `dist`, `widgets/dist`. Kept the Worker name `stockroom-mcp` (steps 13 to 20 share it), D1 `stockroom-mcp-auth`, queues and the Workflow `stockroom-mcp-sales-report`. Renamed only the local database names (`step13` to `step14`) and the package description. No new Neon branch: steps 13 to 20 use the same Neon databases, migrations stay additive (latest 0012 on both). CI: `.github/workflows/step-14.yml`. Typecheck clean, 260 tests pass, `npm run eval:retrieval` passes.
- Prompt 2 (plan), 2026-11-30: plan and the four decisions in DISCUSSION.md; Muhammad took all my picks (one tool, approval inside the task, starter or admin cancels, done at published).
- Prompt 3 (the ticket), 2026-12-01: `src/tasks.ts`: the server announces `io.modelcontextprotocol/tasks` in `server/discover`; `tasks/get` reads the `reports` row (same company wall and starter/admin door as `get_report_status`) and maps it: collecting and awaiting approval = `working` with a status message, published = `completed` with the full report as the tool result, refused/expired/failed = `completed` with `isError` (the spec keeps `failed` for protocol errors; only a run that crashed mid-build is `failed`). A client that didn't declare Tasks gets -32021; a made-up ticket, another company's and a colleague's get the same -32602 "Task not found". `start_sales_report` gives a client that declared Tasks on that request a ticket (`resultType: "task"`, ticket = Workflow run ID, poll 5 s, TTL 8 days), read back from the row first so `tasks/get` finds it at once; everyone else gets the step 13 `run_id`. Report view helpers moved from `src/index.ts` into `src/sales-report.ts` (`reportView`, `reportText`, `runStatus`) so both answers say the same thing. `test/tasks.test.ts` (7). `test/helpers.ts`: `modernRpc` takes the client's capabilities and sends `Mcp-Name`. 267 tests pass, typecheck clean.
