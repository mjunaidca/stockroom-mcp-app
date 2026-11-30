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
