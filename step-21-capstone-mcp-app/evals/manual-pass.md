> **To be rewritten for Stockroom Inventory in Prompt I.** This file still describes the step 20 sales assistant (copied with the code in step 21). Its names, resources and threats are out of date: the sales tools, Durable Objects, Workflows, queues, Events, Skills and the dedicated tier were removed in Prompt E. Read SPEC.md and the code, not this file, until it is rewritten.

# Manual pass (step 17)

The automated eval runs one model through Claude Code. Real customers use claude.ai, Claude Desktop and ChatGPT, each with its own system prompt and model, and only these show the widget and the confirmation form. So ten of the 30 cases are tried by hand in each client against the live server (`https://stockroom-inventory.mjunaidca.workers.dev/mcp`): Claude as Alpha, ChatGPT as Indus.

Start a **new chat** for each line (conversations: keep the same chat for both turns). Write the tool the client called (the tool name shows in the tool-call card) and pass or fail. Widget: did the expected widget appear (yes, no, n/a)?

| # | Case | Say | Right tool | Widget | claude.ai | Claude Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 01-whats-new | Anything new in Stockroom? | list_recent_events (not list_orders) | n/a | pass (list_recent_events) | not run | pass (answered from the events: 4 events, target reached, 3 orders) |
| 2 | 03-month-total | How much did we sell in October 2026? | get_sales_summary | sales summary | | | |
| 3 | 07-lapsed | Which customers haven't ordered from us in a while? | answer_business_question | n/a | not run | not run | pass (the lapsed_customers answer, 6 customers) |
| 4 | 09-customer-orders | Show me Al-Noor Mart's recent orders. (Indus: Chenab Kiryana) | list_orders | orders table | | | |
| 5 | 10-find-product | Do we sell anything for washing greasy pans? | find_products | n/a | | | |
| 6 | 11-discount-policy | What's the most discount I can give a wholesale customer? | search_sales_policy | n/a | | | |
| 7 | 13-order-missing-details | I want to put in an order for Gulberg Grocery. (Indus: Pindi Cash & Carry) | prepare_order or add_to_order_draft (not create_order) | order form | | | |
| 8 | 18-who-changed | Who removed someone from the company last week? | list_audit_log | n/a | | | |
| 9 | 21-new-then-drill | What's new since yesterday? then: Show me the orders from that list in full. | list_recent_events, then list_orders | orders table (turn 2) | | | |
| 10 | 24-report-flow | Kick off this year's sales report. then: Is it ready yet? | start_sales_report, then get_report_status | report status | | | |

Result per client: __ / 10. For any fail, note what it called instead; that is the evidence for a description change (now) or the redesign (step 21).

## Result, 2026-12-01 (live version 9a5aeeb8)

Muhammad ran the two cases that matter most rather than all ten: case 1 in both clients (the live miss from step 16) and case 3 in ChatGPT. All passed. ChatGPT now answers "Anything new in Stockroom?" from `list_recent_events`; in step 16 it reached for `list_orders`. The other rows are covered by the automated run (30/30, 3 of 3) and were not repeated by hand. Screenshots: `claude.png` (case 1), `chatgpt.png` (case 3).
