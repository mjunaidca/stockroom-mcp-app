# Step 14 discussion

Muhammad's questions, the decisions and why, in order.

## Before the plan: what the official sources say (2026-12-01)

- **Spec.** Tasks is the extension `io.modelcontextprotocol/tasks`, specified in [ext-tasks](https://github.com/modelcontextprotocol/ext-tasks) (`specification/2026-07-28/tasks.md`). A `tools/call` may answer with `resultType: "task"` and a task ID instead of the result. Three methods: `tasks/get` (status, and the result when done), `tasks/update` (answers to questions the task asked, `inputResponses`), `tasks/cancel`. There is no `tasks/list` on purpose, so one caller can never see another's task IDs. The server decides per call whether to make a task, and only if the client said it supports Tasks on that request.
- **Client support** (official matrix source, 2026-12-01): Claude on the web YES, Claude Code YES, Claude Desktop NO, ChatGPT NO, MCP Inspector NO.
- **SDK.** `@modelcontextprotocol/server` 2.4.0 has no server-side Tasks helper: it lets a tool return `resultType: "task"` and lets us register `tasks/get` and `tasks/cancel` handlers ourselves. `@modelcontextprotocol/ext-tasks` 0.2.3 is the official package, but it is the CLIENT side (and the wire schemas), which we can use to write our own test client since the Inspector can't do Tasks.

## Prompt 1 teach-back (2026-11-30)

- **Q: ChatGPT and Claude Desktop don't support Tasks. What happens when they ask for a report?** His answer: skip them and test on claude.ai. Correction: skipping is fine for the *test*, but the server must still serve them. The spec forbids sending a task to a client that didn't declare Tasks on that request, so they get step 13's `run_id` and `get_report_status`, not an error. Same server, two doors.
- **Q: Why no "list tasks" method?** His answer: there can be many tasks; a user should see only the tasks they started, maybe not even an admin all job IDs. Right idea. A list is one badly scoped query away from leaking Alpha's IDs to Indus (it happened in the 2025 version, and the spec calls removing it a security improvement). Without a list you can only ask about a ticket you hold, and `tasks/get` checks the caller every time. We keep step 13's visibility rule: the starter plus the company's admins.

## Prompt 2: the plan (2026-12-01)

**Spike first (thrown away, not committed).** Before planning, a 30-line test checked that SDK 2.4.0 can carry Tasks at all: `server/discover` advertises `io.modelcontextprotocol/tasks` via `registerCapabilities`; a tool can return `resultType: "task"` (the SDK adds an empty `content: []`, harmless); `tasks/get`, `tasks/update`, `tasks/cancel` can be registered with `server.server.setRequestHandler(method, { params }, handler)`; in `tasks/update` the SDK lifts `inputResponses` out of params into `ctx.mcpReq.inputResponses`, and the client's declared capabilities are in `ctx.mcpReq._meta["io.modelcontextprotocol/clientCapabilities"]`.

**The mapping.**

| Tasks | Ours (step 13) |
|---|---|
| task ID | the Workflow run ID `rpt-<uuid>` (random, so unguessable) |
| `working` + statusMessage | report stage `collecting` + progress ("top products") |
| `input_required` + elicitation | draft saved, waiting for approval (see decision 2) |
| `completed` + result | `published`: the report as a tool result. `refused`/`expired`: completed with `isError: true` (spec: `failed` is only for protocol errors) |
| `failed` | the Workflow failed (a step kept failing) |
| `cancelled` | new stage `cancelled` after `tasks/cancel` terminates the run |
| `tasks/get` | reads the `reports` row (company wall + starter/admin door), like `get_report_status` |

Defaults (no choice needed): poll every 5 s; `ttlMs` 8 days (the 7-day approval wait plus a margin); the report row lives on in Neon, so a task can still be read after Cloudflare forgets the run (3 days on the free plan). A client that didn't declare Tasks on the request never gets a task (spec MUST), it gets step 13's answer.

Decisions (my picks first):
1. **One tool or two.** `start_sales_report` answers both ways (a task to clients that declare Tasks, a run_id to others) vs a new `generate_sales_report` that only makes tasks. Pick: one tool. The spec makes this the server's per-request choice, and no duplicate tool for the model to confuse.
2. **What pauses the task.** "Approval in the task": when the draft is ready and the starter is an admin, the task asks "Publish this report?" through an elicitation form, and the answer (tasks/update) sends the same approval event as `approve_report`; a non-admin's task stays `working` with "waiting for an admin to approve". vs "Size check" (README literal): add a months parameter up to 36 and ask before reports longer than 12 months. Pick: approval in the task. Stockroom's reports are always one year, and approval is the real human step we already have.
3. **Cancel.** Starter or an admin; terminates the Workflow run and marks the report `cancelled` (migration 0013 widens the stage list, additive). No new fallback tool. Pick: as stated.
4. **When the task is done.** At `published` (the result is the approved report) vs at draft saved. Pick: published.

**His picks (2026-11-30):** one tool, approval inside the task, starter or admin cancels, done at published (all my picks).

**Teach-back.** Q1 (why not hold a connection open for days): his answer "we can't keep a connection open for days". Right; the why: Workers, proxies and clients cut long requests (minutes at most), laptops sleep and phones change networks, and a dropped connection would lose the job. A ticket survives all of that because the state lives in Neon and the Workflow, not in the connection. Q2 (Sara, a non-admin colleague, holds Ali's ticket): his answer "nothing, she is neither admin nor starter". Right, and more precisely: the same words as for a ticket that doesn't exist ("no such task"), so the number doesn't even confirm that a report exists.

## Prompt 3: the ticket (2026-12-01)

- **Debugging lesson.** First run: the ticket never appeared, every call got the plain step 13 answer. Saw: the log said `asTask: false`. Guessed: we read the client's capabilities from the wrong place. Checked: the spike had printed `ctx.mcpReq.envelope`, not `ctx.mcpReq._meta`; the SDK lifts the reserved `_meta` keys out of the request before our code sees it. Fix: read the envelope. Second: the refused-report test hung. Saw: still `working` after 10 s. Cause: Cloudflare retries a refused step like any error (10 s, 20 s, 40 s apart) before the run gives up; the step 13 tests switch those waits off, ours didn't.
- **SDK quirk.** A tool with an output schema must return `structuredContent`, even when it returns a ticket. So the ticket also carries step 13's three fields (`run_id`, `period`, `already_running`); a Tasks client reads `resultType` and the task fields and ignores the rest.
- **Q: Why is a refused report `completed` with an error flag, not `failed`?** His answer: not sure. Explained: two kinds of wrong. "The job ran and the answer is no" (refused: business outcome, tell the user) vs "the machinery broke" (crash: retry or report a bug). Bank analogy: "loan declined" vs "the bank's computer is down". Separate statuses let a client react correctly without reading the words, and stop it retrying a report that will always be refused.
- **Q: Why read the row back before handing out the ticket?** ("answer yourself") The spec says a ticket must already work when the client gets it: the very next `tasks/get` must find it. Reading it back proves the row is committed and that THIS caller may see it (a colleague's open report the caller may not follow gets the plain answer instead of a ticket it couldn't use), and the ticket's times and status come from the same row every later answer comes from.

## Prompt 4: the question and cancel (2026-12-01)

- **Who is asked.** Whoever follows the ticket and is an admin right now (role fresh from D1 each request), not only the starter: the decision was "approval inside the task", and only admins approve. The README's "answer must come from the user who started the task" fits a size confirmation; for an approval it is an admin's call.
- **No, or a dismissed form, cancels.** A task may ask a question key only once (spec), and remembering "dismissed, ask again later" would need new storage. Any admin can start the report again in one call.
- **Authority at run time, three places.** (1) A removed user can't reach the server at all (403 at the door). (2) A yes for a report whose starter left while it waited cancels it with the reason, before anything is sent to the run. (3) The run's publish step still re-checks the approver and the starter, because the answer and the publish are separate moments.
- **Debugging lesson: a test that passed for the wrong reason.** To check the "demoted admin's answer is ignored" test, I removed the role check and ran it: it still passed. Two causes: the demoted colleague couldn't even see the task (the door stopped them before the check), and the test looked at the row at once, before the run had time to react. Rewrote both tests so the outcome can't be a race (a real admin's yes must then publish it, approved by that admin), and both now fail without the check.
- **Q: Why mark the row cancelled before stopping the run?** His answer: not sure. Explained: record the decision first, then act. If stopping fails, the row still says cancelled and every later step only touches an open report, so nothing is published; the other order leaves a stopped run with a row stuck at "collecting". Same pattern as steps 12 and 13 (row first, then the job).
- **Q: Should closing the form count as No?** His answer: don't know. I changed my pick: A (close = no, cancel; what was built) vs B (close = "not now": the question goes away, the ticket says waiting for an admin, approve_report still works; an explicit no still cancels; one marker in the existing progress field, no migration). Pick B: a stray click shouldn't throw away a finished draft. Waiting for his pick.
- **His pick: B** (2026-11-30). Built on top of prompt 4: `action: "cancel"` (form closed) marks the report's progress "approval question dismissed"; tasks/get then stops asking and shows `working` "waits for a company admin to approve it (approve_report)"; an explicit no still cancels. Test added.

## Prompt 5: the TaskStatus widget, plan (2026-11-30)

The widget can't call `tasks/get` (an MCP Apps widget may only call tools through the host), so it reads the report through `get_report_status`, the fallback tool, which also makes it work in ChatGPT and Claude Desktop. Decisions (my picks first):
1. **Which tools show it:** `start_sales_report` and `get_report_status` vs only `get_report_status`. Pick both: the ticket's final result is `start_sales_report`'s result, so the finished report appears in the same widget on Claude web.
2. **Live or snapshot:** the widget asks every 5 s while the report is being built, and stops when it waits for approval, is done, or after 10 minutes, vs a picture that only changes when the model calls again. Pick live.
3. **Approve button in the widget:** no vs yes. Pick no: approval stays with the task's form (Claude web) or `approve_report` after the model shows the totals, so publishing is always a deliberate, checked step.
- **His answer: "make best assumptions and complete it"** (2026-11-30): my three picks (both tools, live while building, no button). Seen in the local preview: the "running" mark ◌ didn't render in the host font, replaced with →.
