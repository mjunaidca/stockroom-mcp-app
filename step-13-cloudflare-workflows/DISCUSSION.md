# Step 13 discussion

Questions, answers and decisions, in order. Claude writes this file; Muhammad's own words go in NOTES.md under "In my words".

## Before the step: one stable address, `stockroom-mcp` (2026-11-30)

### The problem in plain words

Every step so far got a new Worker (`learn-mcp-step-12`, `-13`, ...), so a new URL, so Muhammad had to add a new connector in Claude and ChatGPT and sign in again each time. Real clients never do that: Stockroom's customers connect once and the server changes underneath them. His decision at the end of step 12: one stable Worker, `stockroom-mcp`, that each step also deploys to.

**How we will know it is solved:** he connects `https://stockroom-mcp.mjunaidca.workers.dev/mcp` once in Claude (Alpha) and once in ChatGPT (Indus), and step 14 onwards just works there after a deploy.

### The plan (his pick from step 12)

A Wrangler **environment** named `live` in this step's `wrangler.jsonc`: the same code, built a second time with a different name and its own sign-in database.

| | Per-step Worker | Stable Worker (`--env live`) |
| --- | --- | --- |
| Name / URL | learn-mcp-step-13 | stockroom-mcp |
| Sign-in database (D1) | learn-mcp-step-13-auth, new each step | stockroom-mcp-auth, kept forever |
| Queues | learn-mcp-step-13-order-imports (+dlq) | stockroom-mcp-order-imports (+dlq) |
| Neon, Hyperdrive, KV | shared | shared |
| BETTER_AUTH_SECRET | new each step | set once, never changed |

Why its own D1 and secret: the connector's sign-in (accounts, OAuth clients, tokens and the signing keys, which are encrypted with the secret) lives there. Replace either and every connector has to sign in again, which is the exact pain we are removing. Why its own queues: a queue has one consumer Worker.

### What we hit: the free plan allows 10 D1 databases

Creating `stockroom-mcp-auth` failed: "You have reached the maximum number of D1 databases for your account." The account has exactly 10: `learn-mcp-step-04-auth` to `learn-mcp-step-13-auth` (the last one made minutes earlier, empty). One auth database per step was never going to last 21 steps on the free plan.

The general pattern: **a free-tier quota is a design constraint, so count resources per step times the number of steps before choosing "one of each per step".**

Options (waiting for Muhammad):

- **One Worker from now on (my pick).** Delete the empty `learn-mcp-step-13-auth` (made minutes ago, holds nothing), create `stockroom-mcp-auth`, and from step 13 on deploy only to `stockroom-mcp`. Steps 04 to 12 stay live and untouched. Cost: no separate URL per step from 13 on; the `step-NN-done` tag is the record of each step. Fits "only the final step is graded" and connecting once.
- **Keep both Workers, delete an old step's D1.** For example `learn-mcp-step-04-auth`. That step's sign-in breaks for good, and every later step must delete another one.
- **Workers Paid plan ($5 a month).** The limit goes away and the plan runs as designed.

**Decision (Muhammad, 2026-11-30): one Worker from now on, until step 20.** Step 21 is a new product and will get its own. Because there is now only one Worker, no Wrangler environment is needed: the step's `wrangler.jsonc` simply names `stockroom-mcp`. Steps 04 to 12 keep their own Workers and databases, untouched.

## Prompt 2: the plan (2026-11-30)

### The problem in plain words

Alpha's manager asks: "Build our year-end sales report, and publish it once I approve." Today a tool call has to finish its work and answer within one request. A year-end report is several stages (read, total by month, by product, by customer, save), and then it must **wait, maybe for days, for a human**. Kept inside one request:

- the chat client gives up on a long call, and a Worker request has limits;
- if Neon blips at stage 4, everything starts again from stage 1;
- "wait for the manager" has nowhere to live: a Worker keeps nothing in memory between requests (book 17.4);
- nobody can ask "how far along is it?".

**How we will know it is solved:** the model calls `start_sales_report` and gets a run ID in under a second; `get_report_status` shows the stage and, at the end, "waiting for approval"; an admin approves and the report is published; a forced failure in one stage is retried without redoing the stages before it; a demoted approver means nothing is published.

### The idea: a recipe card with tick boxes

A Workflow is a recipe whose steps get a tick and a saved result the moment they finish (Cloudflare stores them). If the kitchen burns down at step 4, a new cook picks up the card, sees ticks on 1 to 3 with their results, and starts at 4. That is **durable execution**. The rules that follow from it (Cloudflare "Rules of Workflows", checked 2026-11-30):

- Work goes inside `step.do("name", ...)`. Its **return value is the saved result** (at most 1 MiB). Anything kept in a plain variable outside a step can vanish when the run sleeps.
- A failed step is **retried** (default 5 tries, 10 s growing exponentially, 10-minute timeout), so each step must be **idempotent**: running it twice leaves the same result as once.
- Step names are the tick boxes, so they must be fixed text (no timestamps).
- `step.waitForEvent("approval", { type, timeout })` parks the run: no CPU, does not count toward the 100 running instances on the free plan. `instance.sendEvent({ type, payload })` wakes it. An event sent early is held until the run gets there. Timeout (default 24 h, max 365 days) throws, so we catch it and mark the report expired.
- Free plan: 10 ms of CPU per step (waiting for Neon does not count), 3,000 steps a day, 100 running instances, finished runs kept 3 days.
- `instance.status()` gives queued / running / waiting / errored / complete, the error and the final output, but **not which step it is on**.

The general pattern: **"save progress at every checkpoint, so a failure costs one step, not the whole job"** (the same idea as a database transaction log or a game's save points).

### The planned run for Alpha, year ending November 2026

| # | Step | What it does | Saved result | Why it is safe to run twice |
| --- | --- | --- | --- | --- |
| 1 | `record start` | insert the `reports` row (run ID, company, starter, period, stage "collecting") | report ID | `ON CONFLICT (run_id) DO NOTHING` |
| 2 | `totals by month` | one SQL `GROUP BY month` | 12 small rows | read only |
| 3 | `totals by product` | `GROUP BY product`, top 20 | 20 rows | read only |
| 4 | `totals by customer` | `GROUP BY customer`, top 20 | 20 rows | read only |
| 5 | `save draft` | write the summary into the row, stage "awaiting approval" | nothing | `UPDATE ... WHERE run_id` sets the same values |
| 6 | wait `approval` | `waitForEvent`, 7 days | approver ID | (a wait, not work) |
| 7 | `publish` | re-check in D1 that approver is still admin and starter still a member, then stage "published" (or "refused" with the reason) | outcome | `UPDATE ... WHERE stage = 'awaiting approval'` changes nothing the second time |

Every step carries the tenant envelope (`orgId`, `userId`, `requestId`) in the run's params and goes through `tenantRoute` and row-level security.

Tools: `start_sales_report` (write, returns the run ID), `get_report_status` (read only), `approve_report` (write, admins only).

### Decisions (my picks, waiting for Muhammad)

- **Where progress lives: our own `reports` row in Neon (pick)** vs only Cloudflare's instance status. Cloudflare can't tell us the current step, and its records are deleted after 3 days on the free plan; a business report must outlive that, and a row under row-level security makes "only your company's runs" automatic.
- **Where the math happens: in Postgres with `GROUP BY` (pick)** vs fetching orders into the Worker in pages and adding them up there. 10 ms of CPU per step on the free plan; Postgres is built for sums; each step returns a few rows instead of a year of orders.
- **Starting twice: return the run already in progress for the same company and period (pick)** vs a second parallel run.
- **Who starts: any member; who approves: admins only** (README).
- **Approval wait: 7 days, then "expired"**.
- **Period: the 12 months ending with a month the caller names (default: the current month).** Sample data runs 2025-12-02 to 2026-11-18, exactly one such year.

## Prompt 3: the Workflow (2026-11-30)

### Why each step is safe to run twice

| Step | What it does | Run it twice and... |
| --- | --- | --- |
| totals by month / top products / top customers | re-check the starter, write the step's name as `progress`, read with `GROUP BY` | the same words are written again and the same rows come back |
| save draft | one `UPDATE` that sets the summary and moves the stage to awaiting approval, only while collecting or awaiting | the same summary is written again |
| close report (only when something went wrong) | set `failed` or `refused` with a reason, only while still open | nothing changes the second time |

The general pattern: **make a write say the final state ("set stage to X"), not a change ("add one"), and guard it with the state it expects ("only while collecting")**. Then a repeat is harmless.

### One change from the plan

The plan had step 1 "record start" inserting the `reports` row inside the Workflow. It moves into `start_sales_report` (prompt 4), before the run is created, like step 12 saved the `imports` row before queueing. Two reasons: the "only one open report per company and year" guard must answer the model straight away (to hand back the run already going), and `get_report_status` must find the report even in the second before Cloudflare starts the run.

### What Cloudflare stores, and the 1 MiB rule

Each step's result is saved by Cloudflare (at most 1 MiB). Ours are small: 12 months, 20 products, 20 customers. Paging a year of raw orders through steps would have been the costly version (and on the free plan each step gets only 10 ms of CPU).

## Prompt 4: the tools (2026-11-30)

- **Record first, run second.** `start_sales_report` saves the report row, then creates the run. If creating the run fails, the row is closed as failed, so nothing waits forever (the same order as step 12: save the import, then queue).
- **The duplicate guard is the database's.** Two "start" calls at the same moment both try one INSERT; the partial unique index lets one through, and the other gets the winner's run ID back. Checking "is there one already?" in code first would let both see "no" and both start.
- **Who sees a report (my default, open to change):** the person who started it, and the company's admins, because admins approve it. A plain member does not see a colleague's report. Row-level security already keeps other companies out; this adds the person.
- **Run ID only after the row.** `get_report_status` asks Cloudflare about a run only after our row proved the run belongs to this company, so a guessed run ID from another company gets the same "no report" words as a made-up one.

## Prompt 5: waiting for approval (2026-11-30)

**What happens to the run while it waits.** It is parked: no code runs, no CPU is billed, it does not count toward the free plan's 100 running instances, and a redeploy does not lose it. Cloudflare keeps its saved step results and wakes it when the `report-approval` event arrives (or when 7 days pass, which throws, and we mark the report expired).

**Why check the role twice.** `approve_report` checks the caller is an admin at the click. The `publish` step checks again, in D1, right before publishing, because the approval and the publish can be far apart (here seconds, but a retry or a slow run can stretch it) and the bootcamp's rule is that background work never trusts a role captured earlier. Same pattern as step 12's consumer.

**Why only a ready draft can be approved.** Cloudflare holds an event sent before the run reaches its wait. Without the stage check, an admin could "approve" while the numbers are still being added up, and the report would publish numbers nobody looked at.

**A change you can veto:** publishing now makes the report visible to every member of the company (before that, only the starter and admins see it).
