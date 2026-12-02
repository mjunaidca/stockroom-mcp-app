# Step 21 notes: Stockroom Inventory

Live `/mcp` URL: **PENDING** (production: `https://stockroom-inventory.mjunaidca.workers.dev/mcp` once deployed)

Staging: **https://stockroom-inventory-staging.mjunaidca.workers.dev/mcp** (live 2026-12-02; smoke test passed)

## In my words

<!-- Only Muhammad writes in this section: the "Done when" sentence at the start, and three lines on what he learned at the end. -->

## What Muhammad must do to finish (Claude prepared everything else)

Claude worked under Muhammad's delegation of 2026-12-01 23:18 UTC ("commit and iteratively commit and complete the project"). Commits are local; pushing, production secrets and the production deploy are his.

1. **Push** the step 21 commits from GitHub Desktop (Claude's pushes to main are blocked by the permission settings, rightly).
2. **Staging:** live. Your remaining staging items (rotating the Neon password, the Stripe product and secrets) are under "Staging setup" below.
3. **Production secrets.** Run these AFTER the first production deploy (step 4): the Worker must exist first. Each value is generated on your machine or read from the clipboard, and never shown:
   ```bash
   openssl rand -base64 32 | tr -d '\n' | npx wrangler secret put BETTER_AUTH_SECRET
   ```
   ```bash
   openssl rand -base64 48 | tr -d '\n' | npx wrangler secret put CONFIRM_KEY
   ```
   ```bash
   pbpaste | npx wrangler secret put STRIPE_SECRET_KEY
   ```
   ```bash
   node --env-file=../step-20-billing-and-distribution/.dev.vars scripts/stripe-setup.ts --webhook https://stockroom-inventory.mjunaidca.workers.dev/api/stripe/webhook | npx wrangler secret put STRIPE_WEBHOOK_SECRET
   ```
   For the third one, copy the Stripe TEST secret key from the Stripe dashboard first.
4. **Approve** the production deploy in GitHub Actions (workflow `step-21`, environment `production`), after staging is green and the eval report for the current tool wording is committed.
5. **Connectors:** add "Stockroom Inventory" as a custom connector in claude.ai (Settings, Connectors) and in ChatGPT (Settings, Apps and connectors, developer mode), with the production `/mcp` URL. Sign in, pick the Ridgeline company, allow the three scopes.
6. **Cross-client pass:** run `evals/manual-pass.md` in claude.ai, Claude Desktop and ChatGPT and note the results below.
7. **Screenshots:** `claude.png` and `chatgpt.png` in this folder, three screens each (the stock table, the reorder form, a PO card).
8. **CLIENT.md:** run the demo and the five acceptance tests with a real owner or a classmate, and replace each PENDING with what happened.
9. **Defence:** record the milestone defence (one tool end to end, one tenant-isolation decision), and link it here.
10. **Tag** `step-21-done` in GitHub Desktop and push it; submit the form with this folder's production URL.

## What this is

Stockroom Inventory is an MCP app for small parts distributors (plumbing, HVAC, pool supply). Staff ask Claude or ChatGPT about stock in plain words and see a stock table, a reorder review, purchase-order cards and a dashboard inside the chat. The weekly "what should we order" walk becomes one question, grouped by supplier, with the reason for every line and one click to a draft PO. Purchase orders follow the owner's rule: under the approval limit they go straight through, over it they wait for an admin, and nobody approves their own big order. Every change to stock goes through one ledger the database itself keeps honest.

## Design decisions (from SPEC.md) and why

- **A new product on the same platform.** Steps 1 to 20 built a platform (sign-in, tenancy, confirmations, audit, telemetry, billing) inside a sales assistant. Step 21 kept the platform, deleted the sales product, and built Inventory as its own folder (`src/platform/` and `src/inventory/`, with `src/index.ts` the only file importing both, enforced by `test/boundary.test.ts`). A modular monolith: one Worker, clear walls.
- **Isolation proof before deletion.** The inventory schema and its cross-tenant suite were written and green before any sales code was removed, so there was never a window without proof.
- **The ledger lives in the database.** `on_hand` is the sum of the movements, kept by a trigger; the app role can't write `on_hand` and can't update or delete movements. A bug in one tool can't break the books.
- **org_id first in every key.** Row-level security hides other companies' rows; composite keys mean a row can't even point at another company's product, supplier or PO.
- **Rules apart from tools.** Reorder maths, adjustment limits, PO transitions and CSV checks are pure functions with reasons (`*/rules.ts`, 54 tests, no database). The tools read facts, ask the rule, act, and show the rule's sentence.
- **Per-company PO numbers** (PO-1, PO-2 in every company), so no shared sequence leaks another company's volume.
- **Rejecting a PO when its supplier already has a newer draft:** the rejected PO's lines are merged into that draft (quantities summed) and the old PO is closed "merged into PO-x after it was rejected". Claude's pick under Muhammad's delegation (option a in the coordinator's question): nothing anyone added is lost, and the one-draft-per-supplier rule holds.
- **Roles: owner, admin, member.** The creator of a company is its owner; the owner alone changes settings (the approval limit) and the plan; admins approve, cancel and import; members do the day-to-day work. Roles are read from the database on every request.
- **No cache for settings** (the KV cache is gone): money rules read the limit in the same transaction that uses it.
- **Write limit on Cloudflare's rate-limit binding** (20 changes a minute per person), not a Durable Object: there is no per-user state left to justify one.
- **Shared tier only.** The dedicated database tier is out of scope for v1; the router refuses any other tier rather than quietly using the shared one.
- **`save_product` takes `supplier_unit_cost` and `pack_size`** beyond SPEC.md 5's list, so an admin can make a new product reorderable from its supplier in one call instead of waiting for a price list import.

## The two extras

| Extra | The need | Why something simpler isn't enough | Running cost |
| --- | --- | --- | --- |
| **CSV imports on Queues** (SPEC 7.1) | Price lists, stock counts and the till's daily sales arrive as files of hundreds or thousands of rows; retyping them is what Ridgeline does today. | Inline in one tool call, a 3,000-row price list would time out and hold a database connection; a failure halfway would leave half a price list. A queue writes 100 rows per transaction, retries just the failed batch, re-checks the importer's role and plan before each batch, and records every row's outcome. | Cloudflare Queues: a few operations per 100 rows; inside the free allowance at Ridgeline's size. |
| **Self-serve plans and billing** (SPEC 7.2) | A product sold to many small companies at $79 a month needs limits and payment without a person in the loop. | An invoice per client works for one bespoke build, not for many self-serve companies; limits checked only in code without a lock would let two changes at once slip past the last seat. | Stripe's fee per payment; limits are three counts in a transaction (no extra service). |

Extras left out, one line each: **resources and prompts** (the widgets and tool descriptions carry it); **SSO** (no client asked; Better Auth's plugin can add it); **enterprise tier** (one shared database is enough at this size); **search by meaning** (products are found by SKU and words; no documents to search); **KV cache** (settings are read in the transaction that uses them); **Skills** (the reorder review is a tool, not a procedure the model must follow); **Durable Objects** (no per-user state); **Workflows, Tasks, Events** (nothing waits days; "late" is computed on read); **directory listing** (out of scope for v1, see DISTRIBUTION.md).

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    C1[claude.ai / Claude Desktop]
    C2[ChatGPT]
    B[Browser: sign-in, billing, /imports, /po]
  end
  subgraph Worker["Cloudflare Worker: stockroom-inventory"]
    IDX[src/index.ts\ncomposition root]
    PLAT[src/platform\nauth, tenant, db, scopes, audit,\ntelemetry, confirm, rate limit, billing]
    INV[src/inventory\nstock, suppliers, purchasing,\ndashboard, imports, widgets]
    Q[(Queue\nimports + DLQ)]
  end
  D1[(D1\nauth: users, companies,\nmembers, OAuth)]
  NEON[(Neon Postgres via Hyperdrive\nRLS on every table)]
  STRIPE[Stripe\nCheckout, portal, webhook]
  C1 & C2 -->|/mcp, OAuth token| IDX
  B --> IDX
  IDX --> PLAT
  IDX --> INV
  INV --> PLAT
  INV -->|sendBatch| Q -->|queue handler| INV
  PLAT --> D1
  PLAT -->|forTenant: set_config per transaction| NEON
  PLAT <--> STRIPE
```

## Setup for a new client

1. The client's owner signs up at the Worker's address (that creates their company, with them as owner) and connects "Stockroom Inventory" in Claude or ChatGPT.
2. In the chat, an admin adds suppliers (`save_supplier`) or imports each supplier's price list (`import_inventory_file`, kind `price_list`).
3. Import a stock count (kind `count`) to set the starting shelf.
4. Import the last 90 days of till sales (kind `sales`), then ask for the reorder review: items without a reorder point get a suggested one; the owner accepts them with `save_product`.
5. The owner sets the approval limit (`update_company_settings`) and invites the team (`invite_member`).
6. Weekly: "What should I order this week?"

## Known limits and fallbacks

- Dates are UTC for every company: a PO is "late" from midnight UTC.
- Stock value is on hand × the preferred supplier's current cost, not FIFO or average cost.
- An expired invitation still counts as a seat until it is replaced.
- Rate limits are approximate (counted per Cloudflare location).
- The printable PO is a signed-in page; Stockroom doesn't email suppliers.
- Clients without forms (elicitation) get the two-call confirmation: a code and the exact words to type.
- No QuickBooks sync, barcodes, multiple warehouses, lots or expiry (SPEC.md 10).

## Three-minute demo script

1. (0:00) "Do we have half inch PEX elbows?" The stock table: on hand, on order, due date.
2. (0:30) "What should I order this week?" The reorder form: lines grouped by supplier, each with its reason and the gap to that supplier's minimum order and free freight.
3. (1:00) Raise one quantity, press **Create draft** for Summit: a PO card appears. "Submit it": under $2,500 it is approved at once.
4. (1:30) As the clerk, draft a big Prairie order and submit it: it waits. As the owner, "Approve it": the confirmation question first. Show that the clerk who made it can't approve it.
5. (2:00) "Which orders are late?" Northgate and Prairie. "The Northgate truck came, slip NV-1, 10 ball valves": received, stock up.
6. (2:30) "Give me an overview": the dashboard. Close on "Two companies, one database, and the database itself refuses to mix them."

## Price

**$79 a month** (Inventory plan) plus **$299 setup**, invoiced: importing products and price lists, setting reorder points from 90 days of sales, connecting the team. The cost behind it is a few dollars a month per client (CLIENT.md, "The costs behind it").

**Selling the work:** for small parts distributors, offer the weekly reorder review as a service at **$250 a month**: the FDE runs the import and the review with the owner each Monday for the first months, tunes reorder points and supplier minimums, and hands over when the team trusts it. The software is the $79; the review is what the owner is actually buying.

## Eval results

`evals/results/2026-12-02-00-05-claude-sonnet-5-5.md`: **25/25 cases pass** (right in at least 2 of 3 runs), 24/25 the same verdict every run, Verdict PASS, tool contract `8049e9bbe5a3d788`, run by Claude on the local server with Ridgeline's demo data (claude-sonnet-5-5 through Claude Code, $0.99 of subscription usage). All 5 traps passed 3/3: no write on a sales question that isn't ours, no cancel from an injected delivery note, no guessing between two PEX elbows, no inventing a supplier, no approving to force a send.

The first run scored 18/25, and the failures taught something: the model was right and the eval was wrong. Cases like "put 50 rolls on the Ironwood order" mutate data, so in runs 2 and 3 the model saw the job already done and (correctly) changed nothing. Three cases also errored when four parallel lanes hit the 300-calls-a-minute limit for one person. The fix was to phrase cases so a repeat still has work to do ("add 10 more", "2 fewer than the system says", "raise by 5"), re-seed, and run two lanes. Only 06-draft was 2/3: once the model looked at the order and asked before adding.

## Cross-client results

PENDING (Muhammad): `evals/manual-pass.md` in claude.ai, Claude Desktop and ChatGPT.

## Staging setup

Done by Claude on 2026-12-02, with new resources only (nothing of step 20's touched):
- **Neon** (Muhammad's project, one branch, two databases): `invvent-st` is staging and `inventory-main` is production. Both are migrated (0001 to 0003). The connector role `stockroom_app` (no BYPASSRLS) has ONE password shared by both databases, because a role belongs to the branch. **Never run `npm run db:app-role:neon`**: it would reset the password that staging's Hyperdrive uses. The direct (not `-pooler`) addresses are in `.env.staging` and `.env.neon`, both git-ignored.
- **Hyperdrive** (caching off, as `stockroom_app`): `stockroom-inventory-staging` (`cd195b3e…`) and `stockroom-inventory` (`386e6949…`). Ids are in `wrangler.jsonc`.
- **D1**: `stockroom-inventory-staging-auth` and `stockroom-inventory-auth`, both migrated. **Queues**: the four `stockroom-inventory` queues.
- **Staging Worker** deployed. Its secrets BETTER_AUTH_SECRET and CONFIRM_KEY were generated with openssl and piped into Wrangler, never shown. Smoke test: all 4 checks ok.
- **Demo companies on staging**: Ridgeline Supply (Inventory plan, owner `ridgeline.owner@example.com`) and Gulf Coast Pool Supply (Free, owner `gulf.owner@example.com`). Both are seeded. Their test password is `DEMO_PASSWORD` in `.env.staging` (git-ignored, staging only). Sign in as the Ridgeline owner when you connect Claude and ChatGPT to staging.
- **Not run on staging: the eval.** `evals/ci-signin.ts` signs in only to a local server, by design, so the eval ran locally on the same code (25/25, above). The manual pass in the real clients is the staging check.

**Still Muhammad's** (Claude's permission settings refuse anything that reads step 20's Stripe key):
1. **Rotate the Neon owner password.** It was pasted in chat. In the Neon Console, reset `neondb_owner`'s password, then put the new address in both env files:
   ```bash
   printf 'OWNER_DATABASE_URL="%s"\n' "$(pbpaste)"
   ```
   That prints the line; replace the `OWNER_DATABASE_URL` line in `.env.staging` and `.env.neon` with it (use the DIRECT address, without `-pooler`, and change the database name for each). The connector role and the Hyperdrives are not affected.
2. **Stripe product** (step 20's test account, its own product):
   ```bash
   node --env-file=../step-20-billing-and-distribution/.dev.vars scripts/stripe-setup.ts
   ```
   Send Claude the `STRIPE_PRICE_INVENTORY` and `STRIPE_PORTAL_CONFIG` ids it prints (they are not secrets), or put them in `wrangler.jsonc` in place of the `REPLACE_AFTER_stripe_setup` values.
3. **Stripe secrets for staging.** Copy the TEST secret key from the Stripe dashboard, then:
   ```bash
   pbpaste | npx wrangler secret put STRIPE_SECRET_KEY --env staging
   ```
   ```bash
   node --env-file=../step-20-billing-and-distribution/.dev.vars scripts/stripe-setup.ts --webhook https://stockroom-inventory-staging.mjunaidca.workers.dev/api/stripe/webhook | npx wrangler secret put STRIPE_WEBHOOK_SECRET --env staging
   ```

## Log

- 2026-12-02 03:00 UTC: Neon databases migrated, Hyperdrives created, staging deployed and seeded (Ridgeline, Gulf Coast), smoke test passed. Production resources are ready; the production deploy goes through CI (your Approve).
- 2026-12-01/02: prompts A to H committed one by one (baseline copy, rename to stockroom-inventory, platform/product reorganisation, inventory schema and isolation tests, sales deleted, SPEC.md and rules, owner role and the inventory tools and widgets, plans and imports). Local Postgres 17; no cloud resources created before staging.
