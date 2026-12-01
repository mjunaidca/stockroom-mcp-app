# Step 14 notes

Live `/mcp` URL: https://stockroom-mcp.mjunaidca.workers.dev/mcp

From step 13 to step 20 every step deploys to this one stable Worker.

## In my words

_Drafted by Claude from our sessions, at Muhammad's request (2026-12-02); edit any line you'd say differently._

**Done when:** a long report can run as an MCP task the client follows, with the approval asked inside the task, and clients without Tasks still get the same report through the fallback tools.

**What I learned:**
- Tasks let a call return a ticket and finish later, instead of one long tool call or the model polling.
- Spec support and real support differ: claude.ai and ChatGPT did not declare Tasks, so the fallback door is what people use today.
- Build the standard way and a fallback together, and log what each client declares so you know which door it used.

## Local setup

- Local Postgres 17 with pgvector. Databases `stockroom_step14_dev`, `stockroom_step14_test`, `stockroom_step14_indus_dev`, `stockroom_step14_indus_test`.
- `.env` (local owner URLs + Workers AI token), `.env.neon` (same Neon databases as step 13: shared = branch `step-07` database `s6`, Indus = project `stockroom-indus`), `.dev.vars`. All git-ignored, copied from step 13.
- `npm run db:migrate:all && npm run db:app-role && npm run db:migrate:local`, then `npm test` and `npm run dev`.
- **Do not run `npm run db:app-role:neon`.** It resets the `stockroom_app` password the shared Hyperdrive configs hold and would cut steps 07 to 12 off.

## Progress

- Prompt 1 (copy), 2026-12-01: copied step 13 at tag `step-13-done` (3972460) with `git archive`, skipping README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, DEFENCE-CUES, screenshots, env files, `node_modules`, `.wrangler`, `dist`, `widgets/dist`. Kept the Worker name `stockroom-mcp` (steps 13 to 20 share it), D1 `stockroom-mcp-auth`, queues and the Workflow `stockroom-mcp-sales-report`. Renamed only the local database names (`step13` to `step14`) and the package description. No new Neon branch: steps 13 to 20 use the same Neon databases, migrations stay additive (latest 0012 on both). CI: `.github/workflows/step-14.yml`. Typecheck clean, 260 tests pass, `npm run eval:retrieval` passes.
- Prompt 2 (plan), 2026-11-30: plan and the four decisions in DISCUSSION.md; Muhammad took all my picks (one tool, approval inside the task, starter or admin cancels, done at published).
- Prompt 3 (the ticket), 2026-12-01: `src/tasks.ts`: the server announces `io.modelcontextprotocol/tasks` in `server/discover`; `tasks/get` reads the `reports` row (same company wall and starter/admin door as `get_report_status`) and maps it: collecting and awaiting approval = `working` with a status message, published = `completed` with the full report as the tool result, refused/expired/failed = `completed` with `isError` (the spec keeps `failed` for protocol errors; only a run that crashed mid-build is `failed`). A client that didn't declare Tasks gets -32021; a made-up ticket, another company's and a colleague's get the same -32602 "Task not found". `start_sales_report` gives a client that declared Tasks on that request a ticket (`resultType: "task"`, ticket = Workflow run ID, poll 5 s, TTL 8 days), read back from the row first so `tasks/get` finds it at once; everyone else gets the step 13 `run_id`. Report view helpers moved from `src/index.ts` into `src/sales-report.ts` (`reportView`, `reportText`, `runStatus`) so both answers say the same thing. `test/tasks.test.ts` (7). `test/helpers.ts`: `modernRpc` takes the client's capabilities and sends `Mcp-Name`. 267 tests pass, typecheck clean.
- Prompt 4 (progress, the question, cancel), 2026-12-01: `db/migrations/0013_report_cancelled.sql` (additive: the stage list gains `cancelled`; local dev databases only, NOT Neon yet). Progress is the step name the Workflow already writes (`statusMessage`). When the draft is ready, an admin polling the task gets `input_required` with one elicitation form ("Publish the sales report for ...? N orders, revenue X PKR"); a member gets `working` ("waits for a company admin"). `tasks/update`: yes sends the same approval event as `approve_report` (the run still re-checks the approver before publishing); an explicit no cancels the report; a closed form (his pick B) means "not now": not asked again, still waiting for approve_report; answers from a non-admin or to a question that isn't open are acknowledged and ignored; a yes for a report whose starter has left cancels it with the reason. `tasks/cancel`: the starter or an admin; the row says `cancelled` first, then the run is terminated. `sendApproval` and `cancelReport` in `src/sales-report.ts`. 7 more tests in `test/tasks.test.ts` (14), two of them checked to fail with their guard removed. 274 tests pass.
- Prompt 5 (TaskStatus widget), 2026-11-30, my picks at his "make best assumptions": `widgets/task-status/` shown by `start_sales_report` and `get_report_status`. It follows the report through `get_report_status` (a widget can only call tools, not `tasks/get`), every 5 s only while the report is being built, stopping at approval, done, or after 10 minutes. Steps (totals by month, top products, top customers, draft saved, approved), then totals, revenue by month and the top 5 products and customers; a stopped report shows its reason. No Approve button. 459 KB like the other widgets. Checked in a local MCP Apps host (AppBridge) light and dark: started from a bare run_id, polled to the draft, stopped polling. 278 tests pass.
- Deploy, 2026-11-30 (his "complete it"): Neon 0013 applied to both databases (`npm run db:migrate:all:neon`); `npm run deploy`, version 9c15e09e (secret untouched). `stockroom-mcp` and steps 07 to 12 answer: `/mcp` 401 without a token, protected-resource metadata 200.

## Test plan

Client support for Tasks (official matrix, 2026-12-01): Claude on the web YES; Claude Desktop, ChatGPT, MCP Inspector NO. Those get the step 13 tools (`start_sales_report` returns a `run_id`, then `get_report_status`), and the TaskStatus widget follows the report either way.

1. **Claude on the web (Alpha, admin), the task door.** In a new chat: "Build our year-end sales report for the year ending November 2026." Expect: Claude shows the job as a running task (not a run_id to poll), progress moves, then a form "Publish the sales report for 2025-12-01 to 2026-11-30? ..." Answer **Yes**; the task completes with the report. Live log: `report_started` with `asTask: true`, then `report_approval_sent` with `via: "tasks/update"`, `report_published`. Screenshot: `claude.png`.
2. **Cancel (Claude web).** Start another year (2026-10), and stop it in Claude (or answer **No** on the form). Expect the task cancelled; the row `cancelled`; the run terminated in the Cloudflare dashboard (Workflows, `stockroom-mcp-sales-report`).
3. **ChatGPT (Indus), the fallback door.** "Build our year-end sales report for the year ending November 2026." Expect a `run_id`, the TaskStatus widget moving through the steps, then "waiting for a company admin to approve it"; approve when asked with `approve_report`. Live log: `asTask: false`. Screenshot: `chatgpt.png` plus NOTES line "ChatGPT has no Tasks support; uses the fallback tools".
4. **Claude Desktop (optional).** Same as 3; it has no Tasks either.
- Diagnostic, 2026-11-30: `report_started` now logs which extensions the client declared (`clientExtensions`, names only). Deployed 8b7c7dd0 (Cloudflare's API refused four tries, the fifth went through).

## Live test and client support (2026-11-30)

- **Claude (Alpha), claude.ai.** "Build our year-end sales report for the year ending November 2026." The call came from Claude's Cowork mode (`x-anthropic-client: Cowork`) and did NOT declare the Tasks extension, so the server rightly answered through the fallback door (`asTask: false`): `start_sales_report` returned the run_id, the TaskStatus widget followed it to the draft (171 orders, 8,758,470 PKR, steps ticked), and Claude built a Claude Doc from the report (playbook target 112%). The draft (run `rpt-ea4f1a1a...`) waits for approval. Screenshots: `claude.png` (the widget), `claude-report.png` (the document).
- **Settled, 2026-12-01 00:10 UTC.** A fresh claude.ai chat, "year ending October 2026" (a new report, so the log line fires): `report_started` logged `asTask: false, clientExtensions: ["io.modelcontextprotocol/ui"]`. claude.ai (calls sent from its Cowork backend) declares MCP Apps only, not Tasks, for a custom connector today. The fallback door built the report (165 orders, 8.6M PKR) and the TaskStatus widget showed it (`claude-oct.png`).
- **Claude Code in the Desktop app, 2026-12-01 00:17 UTC** ("year ending September 2026"): `asTask: false, clientExtensions: ["io.modelcontextprotocol/ui", "io.modelcontextprotocol/skills"]`. It declares MCP Apps and Skills, still not Tasks; its calls also come through Anthropic's connector (`Claude-User`).
- **Tasks support status.** Official matrix (2026-12-01): Claude web and Claude Code support Tasks; Claude Desktop, ChatGPT and the MCP Inspector don't. In this test Claude's Cowork client did not declare it, so the task door (ticket, `tasks/get`, the publish form, `tasks/update`, `tasks/cancel`) is proven by `test/tasks.test.ts` (15 tests over /mcp in the Workers runtime), not yet live. A plain claude.ai chat is the next live check; the log line shows the declared extensions.
- **ChatGPT (Indus).** Not tested this step (his choice in step 12 and here). ChatGPT has no Tasks support; it gets the same fallback door as the Claude test above.

## Handover to Step 15

- Same stable Worker `stockroom-mcp` (live version 8b7c7dd0), D1 `stockroom-mcp-auth`, never re-put `BETTER_AUTH_SECRET`, DO tags only grow (v1), deploy is `npm run deploy` (Cloudflare's API sometimes refuses with "malformed response"; retry `npx wrangler deploy` after the build).
- Latest Neon migration: 0013 on both databases. Never run `db:app-role:neon`.
- Tasks: `src/tasks.ts` registers `io.modelcontextprotocol/tasks` in server/discover and `tasks/get`, `tasks/update`, `tasks/cancel` by hand (SDK 2.4.0 has no server helper). Client capabilities are in `ctx.mcpReq.envelope`, `inputResponses` in `ctx.mcpReq.inputResponses`. A capability error answers HTTP 400; `modernRpc(method, params, as, clientCapabilities)` in `test/helpers.ts` tolerates it.
- Live: claude.ai custom-connector calls come from Claude's Cowork backend and declare only `io.modelcontextprotocol/ui` (log field `clientExtensions` on `report_started`). Check what a client declares in the log before trusting the support matrix (relevant for Events in step 15).
- Widgets: four (orders-table, sales-chart, order-form, task-status); a local AppBridge preview host lives in the step 14 thread's scratchpad recipe (vite + `@modelcontextprotocol/ext-apps/app-bridge`).

- Live test in ChatGPT (Indus), 2026-12-01 07:00 UTC, while the Worker still ran step 15's code (be1d9ffb): **PASS.** "Start the sales report for the year ending 2026-11" found Indus's report for 2025-12-01 to 2026-11-30 (`rpt-4e189ac0...`, started 2026-11-30 19:55 UTC and approved at 20:01 UTC in the earlier test), so `start_sales_report` returned the existing run instead of starting a second one, and "What's the status of that report?" showed it as published with its totals (172 orders, PKR 9,081,070). Screenshot `chatgpt.png`. Whether ChatGPT used the Tasks methods or the plain tool calls could not be read: Wrangler's login had expired, so the Worker log wasn't available.

## Screenshots

- `chatgpt.png` (2026-12-02): ChatGPT, a new report period (year ending September 2026): started, then the TaskStatus widget showing it built (150 orders, PKR 7.9M), draft ready and waiting for approval. Taken on the live `stockroom-mcp` server on 2026-12-02 (this step's own Worker was retired or replaced; its features run there).
