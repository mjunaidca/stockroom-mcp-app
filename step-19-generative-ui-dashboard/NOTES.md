# Step 19 notes

Live `/mcp` URL: https://stockroom-mcp.mjunaidca.workers.dev/mcp (production)

Staging: https://stockroom-mcp-staging.mjunaidca.workers.dev/mcp

From step 13 to step 20 every step ships to this one stable Worker, now through staging and the Approve button (step 18).

## In my words

**Done when:**

**What I learned:**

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
