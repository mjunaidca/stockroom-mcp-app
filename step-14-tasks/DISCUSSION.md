# Step 14 discussion

Muhammad's questions, the decisions and why, in order.

## Before the plan: what the official sources say (2026-12-01)

- **Spec.** Tasks is the extension `io.modelcontextprotocol/tasks`, specified in [ext-tasks](https://github.com/modelcontextprotocol/ext-tasks) (`specification/2026-07-28/tasks.md`). A `tools/call` may answer with `resultType: "task"` and a task ID instead of the result. Three methods: `tasks/get` (status, and the result when done), `tasks/update` (answers to questions the task asked, `inputResponses`), `tasks/cancel`. There is no `tasks/list` on purpose, so one caller can never see another's task IDs. The server decides per call whether to make a task, and only if the client said it supports Tasks on that request.
- **Client support** (official matrix source, 2026-12-01): Claude on the web YES, Claude Code YES, Claude Desktop NO, ChatGPT NO, MCP Inspector NO.
- **SDK.** `@modelcontextprotocol/server` 2.4.0 has no server-side Tasks helper: it lets a tool return `resultType: "task"` and lets us register `tasks/get` and `tasks/cancel` handlers ourselves. `@modelcontextprotocol/ext-tasks` 0.2.3 is the official package, but it is the CLIENT side (and the wire schemas), which we can use to write our own test client since the Inspector can't do Tasks.

## Prompt 1 teach-back (2026-11-30)

- **Q: ChatGPT and Claude Desktop don't support Tasks. What happens when they ask for a report?** His answer: skip them and test on claude.ai. Correction: skipping is fine for the *test*, but the server must still serve them. The spec forbids sending a task to a client that didn't declare Tasks on that request, so they get step 13's `run_id` and `get_report_status`, not an error. Same server, two doors.
- **Q: Why no "list tasks" method?** His answer: there can be many tasks; a user should see only the tasks they started, maybe not even an admin all job IDs. Right idea. A list is one badly scoped query away from leaking Alpha's IDs to Indus (it happened in the 2025 version, and the spec calls removing it a security improvement). Without a list you can only ask about a ticket you hold, and `tasks/get` checks the caller every time. We keep step 13's visibility rule: the starter plus the company's admins.
