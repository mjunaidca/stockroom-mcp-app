# Step 03: feedback for the bootcamp (panaversity/learn-mcp)

Things I found in this step that are out of date, unclear or worth improving. Each entry is written so it can be pasted into an issue at https://github.com/panaversity/learn-mcp/issues. This file is mine, not the bootcamp's. Every step folder has its own copy.

Status: **Open** = not reported yet, **Reported** = issue created (link added), **Fixed** = fixed upstream.

## 1. The copy prompt keeps the previous step's KV namespace id

- **Status:** Open
- **Where:** `step-03-resources-and-prompts/README.md`, prompt 1 (and step 04's copy prompt).
- **Problem:** the prompt renames the Worker so Step 03 "deploys alongside" Step 02, but the copied `wrangler.jsonc` still binds `NOTES` to Step 02's KV namespace id. Both Workers would then read and write the same live notes, so testing Step 03 (creating and deleting notes) changes the data a grader sees in Step 02. The same rename gap as Step 02 feedback #1 also applies (package name and `McpServer` name).
- **Evidence (2026-11-28):** after copying, `wrangler.jsonc` in step 03 has the same `kv_namespaces[0].id` as step 02.
- **Proposed fix:** add to the copy prompt: "create a new KV namespace for this step (`npx wrangler kv namespace create learn-mcp-step-03-notes`, answering no when Wrangler offers to edit the config) and put its id in the NOTES binding."

## 2. Nothing tells learners how to see the list-changed notice actually arrive

- **Status:** Open
- **Where:** `step-03-resources-and-prompts/README.md`, prompt 3, and the Testing targets.
- **Problem:** prompt 3 asks for the notification but no check. It can't go in the usual Workers test, because the test runner refuses to read one request's stream from another request ("Cannot perform I/O on behalf of a different request"). The MCP Inspector and the hosts don't show it either. On the 2026-07-28 protocol a hand-made request also needs the `MCP-Protocol-Version`, `Mcp-Method` and (for `tools/call`) `Mcp-Name` headers, or the handler answers HTTP 400, code `-32020`.
- **Evidence (2026-11-28):** the vitest test timed out with that I/O error. Two `curl` calls against `wrangler dev` (one holding `subscriptions/listen` open, one calling `create_note`) showed `notifications/resources/list_changed` arriving. The commands are in this step's NOTES.md.
- **Proposed fix:** add to prompt 3: "Show me how to watch the notification arrive with two curl commands against npm run dev: one holding a subscriptions/listen request open, one creating a note."
