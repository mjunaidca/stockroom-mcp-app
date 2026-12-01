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
