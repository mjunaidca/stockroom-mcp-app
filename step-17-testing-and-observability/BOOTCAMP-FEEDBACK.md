# Step 17 bootcamp feedback

Issue-ready findings for panaversity/learn-mcp.

## 1. Prompt 4 assumes the MCP connector can check widgets and is safe to run

- **Status:** open
- **Where:** step-17-testing-and-observability/README.md, prompt 4
- **Problem:** the prompt asks the eval to check "the expected tool, arguments and widget" through the Claude API's MCP connector. The connector supports only tool calls (no resources, so it never sees a widget), and every tool it chooses really runs on the server, so write prompts create real data or stall on confirmations.
- **Evidence:** https://platform.claude.com/docs/en/agents-and-tools/mcp-connector, "Limitations" (only tool calls are supported) and "Authentication" (the caller supplies the OAuth token).
- **Proposed fix:** check widgets through the tool (each tool declares its `ui://` resource), and split the eval: a choice-only run that passes the server's tool list to the Messages API without executing, plus a short read-only run through the connector with a read-scoped token.

## 2. Prompt 1 still creates a new Worker and Neon branch; prompt 4 assumes a staging server

- **Status:** open
- **Where:** step-17 README, prompts 1 and 4
- **Problem:** learners who follow the stable-Worker pattern from step 13 have one Worker and no staging server.
- **Proposed fix:** say "your server (or a staging copy if you have one)".

## 3. Tools accrete step by step and the set is never reviewed as a whole

- **Status:** open
- **Where:** steps 05 to 16 (each README names the tools it adds)
- **Problem:** 23 of our 30 tool names come straight from the step READMEs (`answer_business_question` step 05; `list_orders`, `get_sales_summary`, `create_order` step 06; draft tools step 11; `list_recent_events` step 15; and so on). Each step adds tools for its own technology and none revisits the whole set, so by step 16 a model sees four tools for "what's happening?" and three ways to make an order. Live evidence: ChatGPT answers "anything new?" with `list_orders`, not `list_recent_events`.
- **Proposed fix:** make step 17's eval set the moment to review the whole tool set: measure tool choice, merge or rename overlapping tools into one tool per user intent, re-measure. Step 02's tool-design rules then get applied to the finished server, not just the first few tools.
