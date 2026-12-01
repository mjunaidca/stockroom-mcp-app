# Step 15 notes

Live `/mcp` URL: https://stockroom-mcp.mjunaidca.workers.dev/mcp

From step 13 to step 20 every step deploys to this one stable Worker.

## In my words

**Done when:** Stockroom announces new orders and reached monthly targets as events: clients with the Events extension can poll or receive signed webhooks, and Claude and ChatGPT, which don't support it yet, see the same events through `list_recent_events`.

**What I learned:**
- An event is the server saying "this happened". I built poll and signed webhook delivery, plus a fallback tool for clients without Events.
- The event is saved in the same transaction as the order, so there is never an order nobody hears about; delivery happens afterwards and can repeat safely.
- Check what a client really does, not what the support matrix says: ChatGPT never subscribed (no `events/*` calls, 0 subscriptions), so the fallback is what people use today.

## Local setup

- Local Postgres 17 with pgvector. Databases `stockroom_step15_dev`, `stockroom_step15_test`, `stockroom_step15_indus_dev`, `stockroom_step15_indus_test` (the two dev databases were cloned from step 14's with `createdb -T`, so they already have the seed data and migrations up to 0013).
- `.env`, `.env.neon`, `.dev.vars`: all git-ignored, copied from step 14 (local database names changed to `step15`). `.env.neon` points at the same Neon databases as steps 13 and 14.
- `npm run db:migrate:all && npm run db:app-role && npm run db:migrate:local`, then `npm test` and `npm run dev`.
- **Do not run `npm run db:app-role:neon`.** It resets the `stockroom_app` password the shared Hyperdrive configs hold and would cut steps 07 to 12 off.

## Progress

- Prompt 1 (copy), 2026-12-01: copied step 14 at tag `step-14-done` (dd4986f) with `git archive`, skipping README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, DEFENCE-CUES, screenshots, env files, `node_modules`, `.wrangler`, `dist`, `widgets/dist`. Kept the Worker name `stockroom-mcp`, D1 `stockroom-mcp-auth`, the queues and the Workflow. Renamed only the local database names (`step14` to `step15`) and the package description. No new Neon branch: steps 13 to 20 share the same Neon databases and migrations stay additive (latest 0013 on both). `compatibility_date` is `2026-11-30`, not today (`2026-12-01`): the pinned local runtime (workerd 1.20261123.1) refuses any date newer than 2026-11-30, so every test failed to start with today's date. CI: `.github/workflows/step-15.yml`. Typecheck clean, 278 tests pass, `npm run eval:retrieval` passes.
- Prompt 2 (plan), 2026-12-01: plan and four decisions in DISCUSSION.md. Muhammad said "build it all" before sleeping, so I took my picks (Neon outbox table; poll and webhook, push documented; subscriptions in a Neon table; the playbook's monthly target, once a month). He reviews them in the morning.
- Prompt 3 (define), 2026-12-01: `db/migrations/0014_events.sql` (additive: `events`, the outbox, and `event_subscriptions`, both with forced row-level security; the connector may only INSERT and SELECT events). `src/events.ts`: the two event types with their payload shapes (`events/list` catalog), the outbox writer with a per-company lock, cursors (`c1.<seq>`), poll and the recent-events read. `test/data-matrix.test.ts` now expects 19 company tables and the new grants.
- Prompt 4 (emit), 2026-12-01: `create_order` and `submit_order_draft` write `order.created` (and `sales.threshold_reached` when the month first reaches the playbook target) in the order's own transaction, then send ONE message to the new queue `stockroom-mcp-events`. `src/webhooks.ts`: fan-out to one message per subscriber, signed delivery (Standard Webhooks), the verification challenge, URL checks against SSRF, the client secret sealed with AES-GCM under a key derived from `BETTER_AUTH_SECRET`, membership re-checked at delivery, 410 removes the subscription. `src/event-methods.ts`: `events/list`, `events/poll`, `events/subscribe`, `events/unsubscribe`, and `events/stream` answering Unsupported (push not offered). `test/events.test.ts` (19), `test/event-helpers.ts` (a careful fake receiver).
- Prompt 5 (tasks and widgets), 2026-12-01: `nextAction` in `src/events.ts`: `order.created` suggests `list_orders` (OrdersTable widget), `sales.threshold_reached` suggests `start_sales_report` (Workflow, Task, TaskStatus widget, admin approval). `test/event-flow.test.ts` (3) follows each suggestion exactly as written. Example flow in DISCUSSION.md.
- Prompt 6 (fallback and tests), 2026-12-01: `list_recent_events` (read-only, newest first, each event with its `next_action`; logs which extensions the client declared). `test/events-isolation.test.ts` (9): shared tier, another company's cursors, the Indus dedicated database, webhooks, a removed subscriber, cross-company unsubscribe, the queue running messages twice, one ID everywhere, two orders crossing the target together. 309 tests pass, typecheck clean, retrieval eval passes.
- Deploy, 2026-12-01 02:45 UTC: Neon migration 0014 applied to both databases (direct hosts). **Not deployed yet:** Wrangler's login on this Mac has expired ("auth token has expired and could not be refreshed, and the environment is non-interactive"), so the two queues could not be created and the Worker could not be deployed. See "To finish" below.

- Deployed, 2026-12-01 05:27 UTC, after Muhammad's `wrangler login`: queues `stockroom-mcp-events` and `stockroom-mcp-events-dlq` created, `stockroom-mcp` version be1d9ffb with consumers for both. `/mcp` answers 401 without a token on `stockroom-mcp` and steps 07 to 12.
- Codex review (review only): 7 findings, 6 fixed, 1 deferred to step 17; table in DISCUSSION.md. 312 tests pass.

- Live test in Claude (Alpha), 2026-12-01 06:35 UTC: **PASS.** First try showed an empty feed: no order had been recorded since the deploy (Claude opened the order form and asked before changing the target), confirmed by reading the live database. Second try: target set to 20,000, order SO-1177 for Al-Noor Mart (10 x OIL-CAN-5, 26,900 PKR), then `list_recent_events` returned `order.created` (next: `list_orders`) and `sales.threshold_reached` for 2026-12 (next: `start_sales_report`). Screenshot `claude.png`. Claude only sees events through the fallback tool (no Events support); the `clientExtensions` log line could not be read this time because Wrangler's login expired again before `wrangler tail` started.

## Test plan (live)

- **Claude (Alpha):** "Record an order for Al-Noor Mart: 2 OIL-CAN-5." Then "Anything new?" Claude should call `list_recent_events` and show `order.created` with a suggestion to open it in the orders table. In the Worker log, `recent_events_listed` shows `clientExtensions` (expect `io.modelcontextprotocol/ui` only, no `io.modelcontextprotocol/events`).
- **Threshold:** an admin sets a small monthly target ("set our monthly revenue target to 10,000"), records one more order, then asks "did we hit the target?". Expect `sales.threshold_reached` for the month and the offer to start the sales report.
- **ChatGPT (Indus), optional:** the same. The matrix says ChatGPT supports webhook delivery only; the log line `events_call` shows whether ChatGPT ever calls `events/subscribe`.
- **events/poll and webhooks:** no client we use speaks them, and the MCP Inspector doesn't support Events either. The tests (`test/events.test.ts`, `test/events-isolation.test.ts`) drive them through the same `/mcp` handler.

- Live test in ChatGPT (Indus), 2026-12-01 07:00 UTC: **PASS, through the fallback.** "Record an order for Gulberg Grocery: 2 ATTA-10" recorded SO-1173 (06:59 UTC), and the Indus database holds its `order.created` event (seq 1). When asked "Do you get Stockroom's events automatically, or only when you ask?" it said "Only when I ask". The database confirms it: Indus has **0 rows in `event_subscriptions`**, so ChatGPT never called `events/subscribe`, even though the client matrix lists it as supporting webhooks. In practice no client we target delivers events by itself today; `list_recent_events` is the path both Claude and ChatGPT use. Screenshot `chatgpt.png`. The Worker log (which extensions ChatGPT declared) couldn't be read because Wrangler's login had expired.

- **Live proof, completed 2026-12-01 07:07 UTC (recorded first in step 16's DISCUSSION.md, copied here where it belongs).** Asked again in ChatGPT (Indus): "Anything new in Stockroom?". The Worker log (`wrangler tail`) showed four requests from `openai-mcp/1.0.0`, protocol `2026-07-28`: `resources/read` (the OrdersTable widget), `tools/call list_orders`, `tools/call get_report_status`, `resources/read` again: **no `events/*` call** and no `list_recent_events`. Together with **0 rows in Indus's `event_subscriptions`**, that is two independent proofs that ChatGPT does not use the Events extension today (it never subscribes, never polls), so `list_recent_events` is the path in both clients. This replaces the line above that says the log couldn't be read.

## Screenshots

- `chatgpt.png` (2026-12-02): ChatGPT, "Show my recent events" listing `sales.threshold_reached` (December 2026, target set to PKR 1,000 for the test) and `order.created` (SO-8007), each with its next action. Taken on the live `stockroom-mcp` server on 2026-12-02 (this step's own Worker was retired or replaced; its features run there).
