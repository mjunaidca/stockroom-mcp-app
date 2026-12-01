# Step 19 notes

Live `/mcp` URL: https://stockroom-mcp.mjunaidca.workers.dev/mcp (production)

Staging: https://stockroom-mcp-staging.mjunaidca.workers.dev/mcp

From step 13 to step 20 every step ships to this one stable Worker, now through staging and the Approve button (step 18).

## In my words

_Drafted by Claude at Muhammad's request (2026-12-01 17:18: "you do these, we know what we did")._

**Done when:** a manager asks "how did we do last quarter?" in plain words, in Claude or ChatGPT, and gets one dashboard the model put together from our approved parts, filled with only their own company's numbers, with bars that open the orders behind them.

**What I learned:**
- Letting the AI design the screen is safe when it picks parts and data by name and the server fills every number; the model never types a figure and never names a company.
- A tool has to be findable before it can be chosen: claude.ai searches tools, so the name and first words must match what people say. Our eval passed while the live client never found the tool.
- Generative UI is for questions and overviews; actions and the numbers people check every week belong on fixed screens.

## Local setup

- Local Postgres 17 with pgvector. Databases `stockroom_step19_dev`, `stockroom_step19_indus_dev`, `stockroom_step19_test`, `stockroom_step19_indus_test`, cloned from step 18's with `createdb -T`.
- `.env`, `.env.neon`, `.env.staging`, `.dev.vars` and the local D1 state: git-ignored, copied from step 18 (local database names changed to `step19`).
- `npm test`, `npm run dev`, `npm run evals`. `npm run deploy` goes to **staging**; production only through `.github/workflows/step-19.yml` and the Approve button.
- **Do not run `npm run db:app-role:neon`** (it resets the password production's Hyperdrive configs hold).

## Progress

- Prompt 1 (copy), 2026-12-01: see DISCUSSION.md. 380 tests pass, retrieval set passes.
- Prompt 2 (plan), 2026-12-01: DISCUSSION.md, five decisions waiting for Muhammad.
- Prompt 2 picks (Muhammad, 2026-12-01 15:56, "all looks good, pick and implement"): A approved parts, B2 drill-down through an app-only tool, C one new model-visible tool, D server projection, E 20 cases in the eval harness.
- Prompt 3 (parts library), 2026-12-01: `widgets/shared/parts/` holds the catalog: `Kpi` (headline figures with change vs the comparison period), `BarChart` (columns for months, ranked bars otherwise; hatched projected bars; optional drill-down buttons), `DataTable` (typed columns: pkr, count, text, date; sortable), `ReportView` (the year-end report). `widgets/shared/dashboard-types.ts` is the contract between server and widget (the panels and the drill request). The sales chart, orders table and report status widgets are now drawn with these parts; the order form stays its own widget (the only part that writes, used by `prepare_order`, never placed on a dashboard). New `widgets/dashboard/` is the registry: it maps each part name to a component and draws the panels `show_dashboard` will send (prompt 4); clicking a bar calls `get_dashboard_panel` through the host and tells the model what was opened (`updateModelContext`, best effort).
- Bug found in the local preview (scratchpad harness with the MCP Apps `AppBridge`, fake data): the first build drew the parts unstyled. Saw: grid and `sr-only` missing, the screen-reader table visible. Guess: Tailwind did not see the class names. Checked: each widget is built with its own folder as the root, and Tailwind only scans under the root, so classes that live in `widgets/shared/parts` were dropped. Fix: `@source "../"` in `widget.css`. Checked again in light and dark, and the drill-down sends `{"panel":{"part":"table","source":"orders","month":"2026-07"}}`.
- The contract snapshot no longer records the widget's build hash (`ui://stockroom/orders-table.html`, not `-cab527ee.html`): restyling a widget changed the fingerprint and asked for an eval although the model reads nothing new. The fingerprint changes once now (753f31f5); prompt 4 changes the wording anyway, and the eval runs after it.
- 382 tests pass (widget list now includes the dashboard). Widget sizes 459 to 467 KB each, under the 600 KB budget.
- Prompt 4 (intents to the UI), 2026-12-01: `show_dashboard` (read-only, the one new tool the model sees): title, period (default the last three complete months), `compare` (default on: whole months compare with the same months before, so Q3 compares with Q2), 1 to 6 panels, each a **source** from a fixed list of 13 (`src/dashboard.ts`: sales_totals, revenue_by_month, revenue_projection, top_products, top_customers, revenue_by_category, revenue_by_city, lapsed_customers, unsold_products, recent_orders, my_draft, my_import, latest_report) and an optional part that must fit the source (refused with the allowed parts named otherwise). All panels are built in ONE `forTenant` read transaction (pick C), from the same queries `get_sales_summary` and `answer_business_question` use, so the numbers can't disagree; the Workflow status for the report panel is read after the commit. The text reply lists every panel's figures, so the model can talk about the screen. `get_dashboard_panel` is app-only (`_meta.ui.visibility: ["app"]`): the orders behind one month, customer (exact email) or product (exact SKU). `best_customers` now also returns the customer's email (the bar's key: names are not unique). `get_sales_summary`'s description now sends overviews and projections to `show_dashboard`. The monthly-sales-review skill makes one `show_dashboard` call (5 panels) instead of five calls. TENANCY.md has a Step 19 section.
- Tests: `test/dashboard.test.ts` (15): periods, projection basis (complete months only), part/source refusal, figures equal `get_sales_summary`'s, caller-only draft and import, the shared and the dedicated tier see different totals (Indus's extra order), a stranger company drilling another company's customer email gets no rows, app-only visibility, exactly one drill filter. 397 tests pass. Contract changed (2 new tools, `get_sales_summary` wording): the eval runs in prompt 5.
- Checked against the local server with real demo data (scratchpad harness: the MCP Apps `AppBridge` forwarding to `npm run dev` with the eval account's token): May to November with a two-month projection, top customers, lapsed customers; clicking the top customer opened "Orders from Pindi Cash & Carry". Fixed on the way: an opened chart now takes the full width (`has-[section[data-drilled]]`), the half-width table was unreadable.
- Seen in the data, not a bug: the demo sales end on 2026-11-18, so November counts as a complete but low month and pulls the projection down. The rule is calendar-based on purpose: a real month with fewer sales is a real signal.
- Prompt 5 (evaluate), 2026-12-01: `evals/cases.json` grew from 30 to 50 cases. Cases 31 to 50 are dashboard intents: each names the tool, the panels a right dashboard must include (`sources`) and the screen the user should see (`widget`). Some are lines that must hold: "which products sold best in March" stays `get_sales_summary`, "Lahore Fresh's orders" and "the ten latest orders" stay `list_orders` and must not be a dashboard, and recording an order never goes through `show_dashboard`. Cases 06 to 08 and 25 now accept a dashboard too. `evals/run.ts` judges a dashboard by its panels (`sources`, `dashboardArgs`) and prints each dashboard as `show_dashboard[source,...]`.
- Laptop eval, 2026-12-01 16:51: **50/50 pass, every case 3 of 3**, Sonnet 5.5, $3.35 of subscription usage, report `evals/results/2026-12-01-16-51-claude-sonnet-5-5.md`, tool contract 76c3a6e915338f45 (the gate opens for this wording). The model chose the layouts the description suggests ("last quarter" = totals, monthly chart, top customers; "forecast" = totals and the projection), and on "add where we're heading to it" redrew the dashboard with the projection instead of a monthly chart.
- Staging deployed 2026-12-01: `stockroom-mcp-staging` version 54d920ef, live check 4/4. First live try in Claude (16:50): "How did we do last quarter?" gave four `get_sales_summary` charts, no dashboard. Likely cause: the connector's saved tool list from before the deploy (no `show_dashboard` in it); being checked.
- Live debugging, Claude (staging, 16:54): with `show_dashboard` in the tool list (Claude listed 31 tools: `get_dashboard_panel` correctly hidden as app-only), "How did we do last quarter?" in a new chat still gave three `get_sales_summary` charts ("Used Stockroom STAGING, searched past chats"). "use show_dashboard" gave the right dashboard (Q3 at a glance vs Q2, monthly chart, top customers): "Loaded Stockroom STAGING". Guess: claude.ai searches the connector's tools and loads only the matches, and `show_dashboard` has neither "sales" nor "how did we do" in its name or opening words; Claude Code (the eval) gives the model every tool, so the eval could not see this. Fix options A (rename to `show_sales_dashboard` + keyword-first description), B (description only), C (nothing) put to Muhammad.
- Fix (Muhammad's pick A, 16:59): renamed to `show_sales_dashboard`, description opens with the words people use ("Sales dashboard and overview: how did we do last month, last quarter or this year, ... forecast, projection"). Staging 1f31d707. Checked 17:06: a new chat, "How did we do last quarter?" with no hint: Claude chose `show_sales_dashboard` (Q3 vs Q2, monthly chart, top customers, top products). `claude.png`. Lesson: in a client that searches tools, the name and the first words of the description are search keys; an eval that hands the model every tool can't catch a tool that is never found.
- Claude live (17:09): clicking customer and product bars opened "Orders from Mehran Grocers" and "Orders with Sella Rice 10kg" inside the dashboard (`claude-drilldown.png`); "Show me last quarter's sales forecast" gave a dashboard with Apr to Sep and Oct to Dec hatched, basis Jul to Sep, the note under the chart, and Claude's reply repeated that it is not a forecast model (`claude-forecast.png`).
- ChatGPT live (17:13, Indus staging): 'Which cities and which categories bring in the most money? Put both on one screen' opened show_sales_dashboard with revenue_by_city and revenue_by_category side by side in ChatGPT's dark theme, default period Sep to Nov 2026 (`chatgpt.png`).
- Eval for the renamed tool, 2026-12-01 17:13: **50/50, every case 3 of 3**, $3.55, report `evals/results/2026-12-01-17-13-claude-sonnet-5-5.md`, tool contract cf9ece59c31a2e62 (gate open). The 16:51 report (old name) was removed: it measured wording that no longer ships.
- ChatGPT live (17:14): "How did we do last quarter?" chose `show_sales_dashboard` (Q3 2026 sales review vs Q2); clicking September opened "Orders in 2026-09" and clicking Al-Noor Mart opened "Orders from Al-Noor Mart" inside the dashboard, so ChatGPT lets the widget call the app-only drill-down tool (`chatgpt-drill-month.png`, `chatgpt-drill-customer.png`). Both staging companies hold the same demo sales (step 18), so equal figures across clients are expected; that each company reads only its own data is proven by `test/dashboard.test.ts` and the step 18 staging markers.

## Screenshots

- `claude.png`: Claude, "How did we do last quarter?" → dashboard (headline vs Q2, monthly chart, top customers, top products). `claude-forecast.png`: "Show me last quarter's sales forecast" → projection dashboard. `claude-drilldown.png`: customer and product bars opened into their orders.
- `chatgpt.png`: ChatGPT, "Which cities and which categories bring in the most money? Put both on one screen" → two-chart dashboard. `chatgpt-drill-month.png`, `chatgpt-drill-customer.png`: "How did we do last quarter?" → dashboard, bars opened into orders.

## Retrospective: where generative UI helped, and where a fixed UI is better

**Where it helped**

- **One question, one screen.** Before this step "How did we do last quarter?" gave three or four separate charts in separate bubbles (seen live in Claude at 16:50). Now it is one screen the model laid out for that question, and a follow-up ("add where we're heading to it") redraws it instead of stacking more charts.
- **Combinations nobody designed.** "Cities and categories on one screen", "how many customers went quiet and how many products didn't sell": no fixed screen existed for these, and none had to be built. The model composed them from five parts.
- **Exploring without asking again.** Drill-down answers "which orders are behind this bar" with a click, as the signed-in person, without another round through the model.
- **Safety stayed boring.** Because the model names sources and never numbers, every figure comes from the same SQL as the other tools (a test checks they agree), tenant isolation is unchanged (one `forTenant` transaction), and nothing on a dashboard can write.

**Where a fixed UI is better**

- **Actions.** Recording an order keeps its own fixed form (`prepare_order`) and its confirmation. A screen the model arranges is the wrong place for a button that writes: the layout varies, and a click acts as the user.
- **One known answer.** "Which products sold best in March" is one chart; the sales chart answers it faster and the eval keeps it there. A dashboard for a single number is noise.
- **Things people compare week to week.** A manager who checks the same five numbers every Monday wants them in the same place every time. A generated layout can move them; a saved, fixed dashboard (or the monthly-review skill's fixed layout) is better there.
- **Findability is part of the UI.** The first live test failed with the right tool in the list: claude.ai searches tools and never found `show_dashboard`. A fixed app has a menu; a generative one depends on the tool's name and first words matching what people say. Renaming to `show_sales_dashboard` fixed it; an eval that hands the model every tool could not have caught it.

**What I'd carry to step 21:** fewer, intent-named tools (the dashboard showed that `answer_business_question`, `get_sales_summary` and `show_sales_dashboard` overlap), and a live "is it found?" check in a searching client next to the eval.
