# Step 14 bootcamp feedback

Issue-ready findings for panaversity/learn-mcp.

## 1. Prompt 1 still asks for a new Worker name and a Neon branch

- **Status:** open (same as step 13 finding 2).
- **Where:** `step-14-tasks/README.md`, instruction 1.
- **Problem:** the free plan allows 10 D1 databases, used up by step 13, so a per-step Worker with its own auth database no longer fits. The prompt also asks for a connection string in `.dev.vars`, but since step 6 the Worker reaches Postgres only through Hyperdrive.
- **Proposed fix:** from step 13, keep one stable Worker and add only additive migrations; drop the `.dev.vars` connection string from the prompt.

## 2. The MCP Inspector can't be the fallback for testing Tasks

- **Status:** open.
- **Where:** instruction 6 ("using the MCP Inspector where a client doesn't support Tasks yet").
- **Problem:** the official client matrix (2026-12-01) shows no Tasks support in the Inspector, nor in Claude Desktop or ChatGPT. Only Claude on the web and Claude Code support it.
- **Evidence:** https://modelcontextprotocol.io/extensions/client-matrix
- **Proposed fix:** test Tasks with a small script using the official client package `@modelcontextprotocol/ext-tasks/client`, and in Claude on the web.

## 3. The step names a tool step 13 doesn't have

- **Status:** open.
- **Where:** "What you will build" and prompts 2 and 3 say `generate_sales_report`; step 13's prompts build `start_sales_report` and `get_report_status`.
- **Proposed fix:** say "the step 13 sales report Workflow" or use step 13's tool names.
