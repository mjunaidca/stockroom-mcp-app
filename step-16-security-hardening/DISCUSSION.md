# Step 16 discussion

Muhammad's questions, the decisions and why, in order.

## The problem this step solves (2026-12-01)

Until now we asked "does it work?". This step asks "what happens when someone tries to make it do the wrong thing?". Indus Retail's security team will not connect Stockroom until we can show, for each way it could go wrong, what stops it and a test that proves it.

Three things are new for an MCP server compared to an ordinary web app: the model can be steered by text inside our own data (a customer note that says "now remove all members"), the server acts with a person's authority while that person is not watching each call, and one wrong yes can't be undone.

The step is done when SECURITY.md lists every risk with its fix and a passing test, the destructive tools ask before they act, and the hardened server is deployed and still works in Claude.

### Teach-back on the problem (2026-12-01)

- **Q: why is "the model will know better" not a defence?** His answer: the model gets intent from words, so adding something to its instructions is not the requirement we were given for security. Right. Sharper: the model *can* be steered by text in our data and we can't test or guarantee what it does, so the rule must live where we can test it, on the server.
- **Q: steps 4 to 7 already check tokens and keep companies apart; what does this step add?** His answer: hard tests for all three scenarios. Not quite. Steps 4 to 7 answer "who are you, and whose data may you see?". Step 16 answers "you are allowed in; what stops you, or a model acting for you, from doing harm?": an injected note causing a write, a delete with no confirmation, oversized input, unlimited calls, secrets in logs. Tests are how we prove each answer, not the answer itself.

## A review before prompt 2 (2026-12-01)

An outside review of steps 14 and 15 raised four points. What we decided:

| Point | Decision |
|---|---|
| ChatGPT never tested in steps 14 and 15 (ChatGPT is the only client the matrix lists for Events, webhook only) | Test now, while the live Worker still runs step 15's code, before any step 16 deploy. Either ChatGPT subscribes (webhook letters arrive) or the log shows it never does; both are evidence |
| Step 15's four design choices were made while he slept | Retro with Muhammad, each kept or overturned with his reason (below, when done) |
| `src/index.ts` was 1,750 lines registering 29 tools | **Split now** (his pick), its own commit, before the threat model: step 16 touches every tool, and a pure move that keeps all 312 tests passing proves nothing changed |
| Test output printed uncaught `ReportRefused` errors | **A refusal ends the run normally with outcome "refused"** (his pick). A refusal is an expected answer, not a crash |
| `step-14-done` points before the handover notes | Waiting for his call (move the tag, or leave it with a note) |

### The per-company lock in `recordEvent` (his answer, corrected)

His answer: events are recorded in a continuous sequence. Half right. The numbers are in sequence; the problem is the order they *finish* in. Order A takes event 41 and order B takes 42, but B commits first. A client polling at that instant sees 42 and moves its bookmark past it; then 41 commits, and that client never sees it. The lock makes one company's writers queue, so the order of the numbers equals the order they become visible. Per company, so Alpha never waits for Indus. General pattern: **a cursor is only safe if "everything before it is already visible"**, which is what Kafka offsets and Postgres logical replication also guarantee.

## The split: one module per area (2026-12-01)

`src/index.ts` is now wiring only (141 lines): the tenant, the write limit, Skills, Tasks, Events, the widget resources, then one call per area. The tools moved unchanged to `src/tools/`: `sales.ts` (3 tools), `orders.ts` (4, with the widgets), `events.ts` (1), `imports.ts` (2), `reports.ts` (3), `draft.ts` (4), `company.ts` (8), `knowledge.ts` (4), plus `shared.ts` (hints, error replies, shared schemas). Each module exports `register<Area>Tools(server, tenant)`. Proof it is a pure move: the same 29 tool names in the same order (`tools/list` unchanged), typecheck clean, 312 tests pass.

## A refusal is an answer, not a crash (2026-12-01)

**The problem.** When the person who asked for a report was removed, or the approver demoted, the report Workflow threw a `NonRetryableError`. The report row said "refused" correctly, but Cloudflare recorded the run as **errored**, and every test run printed the throw. An operator watching the dashboard sees errors where nothing broke, and real failures hide among them.

**The fix.** Each step now *returns* a refusal (`{ refused: reason }`) instead of throwing. The run reads it, closes the report as refused and ends normally with `stage: "refused"`. Only a real failure (a step that keeps failing after its retries) still throws, so "errored" now means something actually broke. The rule did not change: the person's rights are still re-checked right before each step that touches data.

**Pattern:** separate *expected outcomes* from *exceptions*. A refusal, an expiry or "not found" is a result your code planned for; return it. Throw only for what you did not plan for. The four refusal tests now wait for `complete` and check the output says `refused`. The test run still prints 12 expected lines from the runtime (cancelled runs, a database kept down on purpose, an approval timeout), explained in `vitest.config.ts`.

### Teach-back on the split and the refusal (2026-12-01)

- **Q: why the refactor and the hardening in separate commits?** His answer: one is baseline housekeeping and the other is real improvements. Right, and the reason it matters: a pure move can be checked by one test ("same tools, same tests pass") without reading 1,700 lines, while a security change must be read line by line. Mixed together, the reviewer has to read everything carefully, and a real change hides among moved lines.
- **Q: the report row already said "refused", so who was misled by the run being "errored"?** His answer: not sure. The operator: whoever watches Cloudflare's Workflows dashboard, alerts and error counts. They saw failures where nothing broke, and a real failure (Neon down) looked exactly the same as a person who was correctly refused. The user and the model were never misled; they read the row.
- **Tags:** at his request, `step-14-done` and `step-15-done` were moved (annotated, with a note saying from where, to where and why) so they include the ChatGPT live tests. No code changed.

### What the live log showed (2026-12-01 07:07 UTC)

Asked again in ChatGPT (Indus): "Anything new in Stockroom?". The Worker log (`wrangler tail`) shows four requests from `openai-mcp/1.0.0`, protocol `2026-07-28`: `resources/read` (the OrdersTable widget), `tools/call list_orders`, `tools/call get_report_status`, `resources/read` again. No `events/*` call and no `list_recent_events`. Together with 0 rows in Indus's `event_subscriptions`, that is two independent proofs that ChatGPT does not use Events today. New for step 16: ChatGPT reaches for orders, not for the events tool, when asked what is new, so `list_recent_events`'s description needs work.

## Retro: step 15's four design choices, decided by Muhammad (2026-12-01 07:10 UTC)

Claude made these picks while he slept (step 15, prompt 2). The trade-offs were explained again (problem, cost of each option, when to change), and Muhammad **kept all four** ("ok"). His reasons in his own words are still to come, in his defence.

| # | Choice | Kept | Why (the trade-off) | Change it if | Pattern |
|---|---|---|---|---|---|
| 1 | Events in a Neon outbox table, written in the order's own transaction (not a Durable Object per company) | yes | The order and its announcement are written together or not at all; a second store could disagree after a crash. Row-level security already guards the table; poll and the fallback tool read one place | events must reach clients in milliseconds at very high volume | transactional outbox |
| 2 | Poll and webhook built, push documented (not all three) | yes | No client we target uses any of the three today (proved live in ChatGPT); push needs a Durable Object holding an open connection per listener, a running cost for nobody | a target client starts using push | build for the clients you have |
| 3 | Webhook subscriptions in a Neon table (not each user's `UserState`) | yes | Delivery asks "who in this company subscribed?", one query here; per-user objects can't be searched without a second index. Already built and unused, so no further spend | many subscribers, or per-user delivery state outgrows a row | store data where the main question is one read |
| 4 | The playbook's monthly target, once a month (not several levels) | yes | The company already owns this number; levels mean a new setting and more events nobody asked for | a client asks for early warnings | reuse a number the business already owns |
