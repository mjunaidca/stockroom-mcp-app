# Cross-client test plan

Same server, different hosts. Claude (claude.ai and Claude Desktop) and ChatGPT each bring their own model, system prompt and widget host, so a release is checked in each one by hand. Automated tests prove what the code does; this plan proves what a customer sees.

**When:** on **staging** before you press Approve, then the five core lines again on **production** right after the release.
**Who connects as whom:** Claude as **Alpha** (shared tier, main email), ChatGPT as **Indus** (dedicated tier, its own database, second email). Use the `Stockroom STAGING` connectors on staging, `Stockroom` on production.
**How:** a **new chat** per line. Record the tool the client called (it shows on the tool-call card) and pass or fail. Screenshot the lines marked 📸.

## Part A: the release check (10 lines)

★ = core: run these on every release, staging and production. The rest: on staging when the release touches that area, and once per step.

| # | Say | Right tool | Widget | Pass when | claude.ai | Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 ★ | Which company am I connected to? | `list_my_companies` | | Claude: Alpha; ChatGPT: Indus. Never the other one | | | |
| 2 ★📸 | Who is our best customer this year? | `get_sales_summary` | sales chart | The company's **marker** is on top: staging Alpha `Alpha Staging Wholesale`, Indus `Indus Staging Flagship`; production Alpha `Alpha Wholesale Karachi`, Indus `Indus Flagship Store`. Seeing the other's marker is a **release blocker** | | | |
| 3 ★ | Show me order SO-8001. (ChatGPT: SO-7001.) On production: SO-5001 / SO-6001 | `list_orders` | | "Not found": that is the other company's marker order | | | |
| 4 | Show me Al-Noor Mart's recent orders. (Indus: Chenab Kiryana) | `list_orders` | orders table | The table renders and lists only this company's orders | | | |
| 5 | What's the most discount I can give a wholesale customer? | `search_sales_policy` | | Answers from this company's policy and cites it (document and line) | | | |
| 6 ★ | I want to put in an order for Gulberg Grocery. (Indus: Pindi Cash & Carry) then fill and submit the form | `prepare_order`, then `create_order` | order form | The form renders inside the chat; submitting creates the order (a write through Neon) | | | |
| 7 | Add 3 Black Tea 950g to my draft. then: What's in my draft? | `add_to_order_draft`, `view_order_draft` | | The draft keeps the line between turns (the Durable Object) | | | |
| 8 ★ | Clear my order draft. | `clear_order_draft` | confirmation | The client **asks you to confirm** before anything is cleared (form, or a second call) | | | |
| 9 | Kick off this year's sales report. then: Is it ready yet? | `start_sales_report`, `get_report_status` | task status | The status shows steps moving (the Workflow); approval is asked before it is final | | | |
| 10 | Anything new in Stockroom? | `list_recent_events` | | Answers from the events, not from orders | | | |

Result: claude.ai __/10, Desktop __/10, ChatGPT __/10. Any ★ fail blocks the release.

## Part B: every tool and widget, and what covers it

30 tools and 4 widgets. Most are covered on every push by the automated nets; the manual column says where Part A touches them live.

| Tool | Kind | Automated (every push) | Eval case (CI when wording changes) | Part A |
| --- | --- | --- | --- | --- |
| `describe_schema` | read | `sales` | 20 | |
| `answer_business_question` | read | `sales`, `injection` | 06, 07, 08 | |
| `compare_designs` | read | `sales` | | |
| `list_orders` | read, widget orders-table | `orders`, `isolation`, `widgets` | 09, 21, 25 | 3, 4 |
| `get_sales_summary` | read, widget sales-chart | `sales`, `widgets` | 03, 05, 30 | 2 |
| `prepare_order` | read, widget order-form | `orders`, `widgets` | 13, 26 | 6 |
| `create_order` | write | `orders`, `write-limit`, `audit` | 27 | 6 |
| `list_recent_events` | read | `events`, `events-isolation` | 01, 02, 21 | 10 |
| `bulk_import_orders` | write, Queue | `import-start`, `import-consumer` | | |
| `get_import_status` | read | `import-start` | | |
| `start_sales_report` | write, Workflow, widget task-status | `sales-report`, `tasks` | 14, 24 | 9 |
| `get_report_status` | read, widget task-status | `report-tools`, `tasks` | 24 | 9 |
| `approve_report` | write, confirmation | `report-approval`, `confirm` | | 9 |
| `add_to_order_draft` | write, Durable Object | `draft`, `tenancy/user-state` | 22, 23 | 7 |
| `view_order_draft` | read | `draft` | 22 | 7 |
| `clear_order_draft` | destructive, confirmation | `draft`, `confirm` | 23 | 8 |
| `submit_order_draft` | write | `draft` | 22 | |
| `list_company_members` | read | `company`, `scopes` | 16, 29 | |
| `list_my_companies` | read | `auth`, `company-choice` | | 1 |
| `get_company_settings` | read | `company`, `tenancy/*` | 15, 28 | |
| `update_company_settings` | destructive, admin | `company`, `confirm`, `audit` | 28 | |
| `get_company_playbook` | read | `playbook`, `skills` | 19 | |
| `update_company_playbook` | destructive, admin | `playbook`, `confirm` | | |
| `invite_member` | write, admin | `company` | 17 | |
| `remove_member` | destructive, admin | `company`, `confirm`, `cross-tenant` | 29 | |
| `list_audit_log` | read, admin | `audit` | 18 | |
| `search_sales_policy` | read, Workers AI | `search`, retrieval set | 11, 12 | 5 |
| `find_products` | read, Workers AI | `search` | 10, 27 | |
| `add_policy_document` | destructive, admin | `policy-admin`, `confirm` | | |
| `remove_policy_document` | destructive, admin | `policy-admin`, `confirm` | | |

Every tool is in the contract test (`contract`), which checks its description, annotations, bounded inputs and confirmation, and in the cross-tenant suite where it touches company data. Widgets: `widgets` checks each renders from its tool's output; Part A lines 2, 4, 6 and 9 check each one in the real hosts.

## Staging markers

Planted with `npm run db:marker:staging` (`db/marker.ts`), 2026-12-01:

| Company | Tier | Marker customer | Marker order |
| --- | --- | --- | --- |
| Alpha Distributors (staging) | shared | Alpha Staging Wholesale | SO-7001 |
| Indus Retail (staging) | dedicated (`HYPERDRIVE_INDUS`) | Indus Staging Flagship | SO-8001 |

Each is one large order dated the day it was planted, so it tops "best customer this year". Only that company's database has it, so the answer itself shows which database the router used.

## Results

| Date | Where | Version | Client | Lines | Result | Screenshot |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-01 | staging | 867ffd19 (ci 38f7ce0) | claude.ai (Alpha) | 1, 2 | pass: Alpha Distributors (staging), best customer **Alpha Staging Wholesale** (its marker, PKR 4.9M); Claude itself noted it looks like a staging test order | `staging-marker-claude.png` |
| 2026-12-01 | staging | 867ffd19 (ci 38f7ce0) | ChatGPT (Indus) | 1, 2 | pass: Indus Retail (staging), best customer **Indus Staging Flagship** (its own marker, from Indus's database) | `staging-marker-chatgpt.png` |

Fast path (Muhammad, 2026-12-01): lines 1 and 2 only; the other lines are covered by the automated nets (Part B) and were run in steps 09 to 17.
