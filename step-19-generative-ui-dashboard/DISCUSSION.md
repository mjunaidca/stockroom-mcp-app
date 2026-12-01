# Step 19 discussion

Questions, answers and decisions for step 19, in order. Muhammad's own words go in NOTES.md under "In my words".

## Prompt 1: copy (2026-12-01)

Copied step 18 at tag `step-18-done` (2de7faa) with `git archive`. Skipped README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, DEFENCE-CUES, CODEX-REVIEW and the screenshots; kept the living documents (SECURITY, TENANCY, TESTING, OBSERVABILITY, ENVIRONMENTS, RELEASE, CROSS-CLIENT-TEST-PLAN) and the committed eval reports (the evidence gate needs the report for the current tool wording).

The README's prompt 1 (new Worker `learn-mcp-step-19`, Neon branch `step-19`) is superseded by the standing decision that steps 13 to 20 ship to `stockroom-mcp`, now through staging and the Approve button. Local databases `stockroom_step19_*` cloned from step 18's with `createdb -T`. CI `.github/workflows/step-19.yml` is step 18's pipeline with step 19's paths. Typecheck clean, 380 tests pass, retrieval set passes.

## Prompt 2: design the dashboard (plan, waiting for Muhammad)

### The problem in plain words

Today a manager who asks "how did we do last quarter?" gets one widget per tool call: a chart from `get_sales_summary`, then maybe a table from `list_orders`, each in its own bubble, and the model has to decide on its own which of 30 tools to chain. Nothing puts the answer on **one screen**. And there are questions no widget answers at all: what is in my draft, how is my import going, where is my report, what is the trend heading to.

Solved when: ten plain-language intents each produce the right screen, with live numbers from the caller's company only, in Claude and in ChatGPT, and an eval proves the model picks it.

### The idea: three ways to let the AI shape a screen (book lesson 20.10)

| | Fixed screens (today, step 9) | Approved parts (pick) | Open screens |
| --- | --- | --- | --- |
| Who designs the screen | We do, one per tool | The model, from our catalog of 5 parts | The model writes HTML |
| How it combines views | It can't: one tool, one screen | One spec, several panels | Anything |
| Where numbers come from | Our SQL | Our SQL: the spec names a data source, never the numbers | Whatever the model writes |
| Safety | Highest | High: only catalog parts render, data is fetched by the server under the caller's tenant | Lowest: model-written code in the chat |
| Cost to build | Lowest | One new tool, one dashboard widget, a parts library | Low to build, high to keep safe |

**Reusable pattern: catalog, spec, registry.** The server publishes a catalog of allowed parts; the model sends a spec that only uses catalog parts (as tool input, so the schema validates it); the page maps each part name to real code. Same pattern as Google's A2UI, but inside a normal MCP App, which both Claude and ChatGPT render today.

### Example from our app

"How did we do last quarter?" becomes one call:

```
show_dashboard({
  title: "Q3 2026 at a glance",
  from: "2026-07-01", to: "2026-09-30",
  panels: [
    { part: "kpi",   source: "sales_totals" },          // revenue, orders, avg order, vs previous period
    { part: "chart", source: "revenue_by_month" },
    { part: "table", source: "top_customers", limit: 5 }
  ]
})
```

The model chose the parts and the sources. The server runs the three queries for the caller's company, and the widget draws them. The model never types a number, so it cannot invent one, and it never names a company, so it cannot reach another one.

### Ten intents mapped

| # | Intent (what a manager types) | Tool or skill | Panels on screen | Feeds from |
| --- | --- | --- | --- | --- |
| 1 | How did we do last quarter? | `show_dashboard` | KPI (vs previous quarter), chart by month, top customers table | Neon |
| 2 | Show me last quarter's sales forecast | `show_dashboard` | chart by month with a labelled projection, KPI run rate | Neon (projection computed by the server) |
| 3 | Who are our best customers this year? | `show_dashboard` | chart by customer, table | Neon |
| 4 | Which products aren't selling? | `show_dashboard` | KPI count, table of unsold products | Neon |
| 5 | Who stopped ordering from us? | `show_dashboard` | table of lapsed customers | Neon |
| 6 | Give me the October sales review | `monthly-sales-review` skill, then `show_dashboard` | KPI vs target, chart, top products, top customers, watch list | Neon + playbook |
| 7 | Where do we sell most, by city or category? | `show_dashboard` | chart by city or category | Neon |
| 8 | What's in my draft order? | `show_dashboard` (or `view_order_draft`) | draft table + total KPI | the user's Durable Object |
| 9 | How is my order import going? | `show_dashboard` (or `get_import_status`) | import KPI (rows done, failed) | Neon import rows fed by the Queue |
| 10 | Where is the year-end report? | `get_report_status` (existing widget) or a report panel | report part | the Workflow |

Writes stay where they are: "start an order for Lahore Fresh" is still `prepare_order` (the form part) and recording it is still `create_order` with its confirmation. `show_dashboard` only reads. That is the governance line: the model may arrange the screen freely because nothing on it can change data.

### Decisions for Muhammad

**A. Screen model.** 1 = keep one widget per tool and add more tools; 2 = approved parts: one read-only `show_dashboard` tool with a catalog of 5 parts (KPI card, table, chart, form, report) and a list of named data sources (**my pick**); 3 = open screens (model writes HTML). Why 2: it is the only option that puts several views on one screen while keeping our SQL as the only source of numbers. What goes wrong with 3: a prompt-injected customer name could become page code, and every number is whatever the model typed.

**B. Existing widget tools.** 1 = keep `list_orders`, `get_sales_summary`, `prepare_order`, `get_report_status` and their widgets, but rebuild their screens from the same parts library (**my pick**); 2 = remove them and route everything through `show_dashboard`. Why 1: steps 05 to 18 are graded on those names, and the tool-set redesign is step 21's job. The cost: two ways to show a chart, so the descriptions must say when to use which (the eval checks it).

**C. Where the numbers are fetched.** 1 = the spec names sources and the server fetches all panels in **one tenant transaction** (one Neon connection for the whole dashboard) (**my pick**); 2 = each panel calls its own tool from the widget after it opens (`callServerTool`). Why 1: one round trip, one connection, and the whole screen is a consistent snapshot. This is also the speed fix step 18 left in the backlog, applied where it matters most: a dashboard runs 3 to 6 queries, and today each `forTenant` opens its own connection. Option 2 is slower and the model never sees the numbers it is meant to talk about.

**D. Forecast (intent 2).** 1 = a simple server-side projection (average of the last three complete months, carried forward, drawn dashed and labelled "projection, not a forecast model") (**my pick**); 2 = say we have no forecast. Why 1: it answers the README's own example honestly and the label keeps it from pretending to be more.

**E. Evaluation (prompt 5).** 1 = add 20 intent cases to the existing eval harness (Claude Code headless against the local server; it checks the tool and the panel parts chosen), plus a short manual pass of 2 to 3 intents per client (**my pick**); 2 = run all 20 by hand in both clients. Why 1: it is repeatable, and it is the evidence the release gate already asks for when tool wording changes.

### Build order if the picks hold

1. Prompt 3: parts library (`widgets/shared/parts/`: Kpi, Table, Chart, Form, Report) with one theme; the four existing widgets rebuilt from it; a new `dashboard` widget that renders a spec.
2. Prompt 4: `show_dashboard` (read-only, spec schema with at most 6 panels, sources as an enum, part and source must fit together), the data sources in one tenant transaction, the projection, `monthly-sales-review` updated to end in one dashboard, tool descriptions that say when to use which, cross-tenant tests for every source.
3. Prompt 5: 20 eval cases, laptop eval report (opens the gate), staging deploy, short manual pass in both clients.
4. Prompt 6: NOTES.md retrospective, screenshots, release through the pipeline (Approve), tag.

### Teach-back (2026-12-01 15:47)

1. *Why does "the spec names a source, not the numbers" make it trustworthy?* Muhammad: "we get a generative on-demand dashboard rather than old fixed UIs." Correction: that is what approved parts give us, not why we can trust it. Trust comes from where the numbers are made: our SQL, run by the server under the caller's tenant. The model can only pick from a list, so it cannot invent a figure or reach another company.
2. *What goes wrong if the model can put a "Record order" button on any screen?* Muhammad: "the dashboard can now take actions, the opposite of a view dashboard." Right direction. The sharper reason: a click acts as the signed-in user (book 20.4). If the model, or a prompt-injected customer name it read, can place an action anywhere, writes escape the one place we built confirmations for (`create_order` and its sealed confirmation). Keeping `show_dashboard` read-only keeps the model free to arrange and unable to act.

### Picks round 1 (2026-12-01 15:52)

Muhammad: baseline "commit" (7616759, local; push blocked for Claude, he pushes). D ok, E ok. C "yes, but not a lot of tools". A unsure ("do we run SQL?"). B asked what a bolder option looks like.

- A explained: yes, the Worker runs our own pre-written SQL (the same kind `get_sales_summary` runs today). The model only sends names from a list.
- B bolder options offered: B2 drill-down inside the dashboard through app-only tools (`_meta.ui.visibility: ["app"]`, supported by ext-apps 2.0.4: the widget can call them, the model never sees them); B3 make `show_dashboard` the only read door and hide the old read tools from the model (overlaps step 21's redesign, changes graded behaviour); B4 the A2UI spec format (standard, but no client renders it natively). My pick B2.
- C: the plan adds one model-visible tool (31 in all). Data sources are an enum inside it, not tools. B2's drill-down tools are app-only, so the model's list does not grow.

## Prompt 3 teach-back (2026-12-01 16:10)

1. *Why is a click through the chat app safer than the widget having its own address?* Muhammad: "you answer." Answer: through the host, the click carries the same signed-in token to the same `/mcp`, so the server checks who you are and which company you belong to exactly as for the model. A widget with its own address would need its own credential inside the page, a second door to guard, and that credential could be read or replayed by anything that runs in the page.
2. *Why does the projected bar look different?* Muhammad: "because it's a prediction, while the others show data that is present." Right. The look is the honesty: a note can be missed or cropped out of a screenshot, the hatching travels with the bar.

## Prompt 4 teach-back (2026-12-01 16:33, Muhammad: "answer yourself")

1. *What goes wrong if both tools claim every sales question?* The model picks one at random from turn to turn, so the same question gets a chart one day and a dashboard the next, and the eval can't pin a right answer. Each tool's description owns a kind of question: `get_sales_summary` one breakdown, `show_dashboard` an overview, several views or a projection. The eval cases check that line.
2. *Skip a month that "looks" incomplete, or count by the calendar?* Calendar. "Looks incomplete" means guessing from the data, and a genuinely bad month looks exactly like missing data: skipping it would hide the very drop a manager needs to see. The demo data ending on 18 November is a demo problem, not a rule problem; the note under the chart names the months used, so a person can judge.
