# Step 20 discussion

Questions, answers and decisions for step 20, in order. Muhammad's own words go in NOTES.md under "In my words".

## Prompt 1: copy (2026-12-01)

Copied step 19 at tag `step-19-done` (c0ee419) with `git archive`. Skipped README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, DEFENCE-CUES, CODEX-REVIEW and the screenshots; kept the living documents (SECURITY, TENANCY, TESTING, OBSERVABILITY, ENVIRONMENTS, RELEASE, CROSS-CLIENT-TEST-PLAN) and the committed eval reports (the evidence gate needs the report for the current tool wording).

The README's prompt 1 (new Worker `learn-mcp-step-20`, Neon branch `step-20`) is superseded by the standing decision that steps 13 to 20 ship to `stockroom-mcp`, through staging and the Approve button. Local databases `stockroom_step20_*` cloned from step 19's with `createdb -T`. CI `.github/workflows/step-20.yml` is step 19's pipeline with step 20's paths. `compatibility_date` stays 2026-11-30 (the local workerd refused a newer date in step 15). Typecheck clean, 397 tests pass, retrieval set passes.

Production runs step-19-done (ci c0ee419, version 4331990c, live check 4/4) since 2026-12-01 22:38 PKT. The baseline commit also carries the two uncommitted release lines in step-19's NOTES.md (the approval mix-up), as the coordinator asked.

## Prompt 2: design the plans (plan, waiting for Muhammad)

### The problem in plain words

Today anyone who signs up gets everything, forever, for free. Every call costs Stockroom something (a Neon query, a bge-m3 embedding, a Workflow run), and one busy company can run up the bill for all. There is no way to pay, no way to know how much a company used, and nothing a directory reviewer could look at.

Solved when: each company has a plan; every tool call is checked against that plan and that company's usage **on the server**; reaching a limit gives a clear message and a way to upgrade that never asks for a card in the chat; paying on Stripe's page changes the plan only when Stripe's signed webhook says so; and the billing attack tests (wrong company, wrong person, duplicate and late events, 20 calls at once, cancellation mid-job) pass.

### The idea, with our app

Think of a gym. The front desk (our server) checks your card on every visit, not the treadmill (the widget) and not your friend who says "he's paid" (the model). You pay at the bank (Stripe's page), and the bank tells the gym by letter (webhook). The gym only believes letters with the bank's seal (signature), and remembers which letters it has already read (event IDs).

In Stockroom: Alpha's manager asks "How did we do last quarter?". Before `show_sales_dashboard` runs, the server asks Alpha's usage counter "take 1 unit if Alpha has one left this month". The counter is one Durable Object named `org:<alphaId>`, so 20 calls at once queue up at the same desk and can't all slip through. If Alpha is out, the tool returns a normal tool error: "Alpha has used its 200 free units for December. An owner or admin can upgrade at ...". The model reads that and tells the person.

**Reusable pattern: entitlement check at the gate + metering + payment out of band + webhook as the only source of truth.** Same shape as step 7's tenant check and step 11's rate limit, with money behind it.

### What each piece costs us (why limits exist)

| Cost driver | Where in our app | Rough cost |
| --- | --- | --- |
| Worker requests | every call | Free plan 100k/day; Paid $5/month includes 10M |
| Neon compute | every data tool, the dashboard's one transaction | scales with active hours |
| Workers AI (bge-m3) | `search_sales_policy`, `find_products`, `add_policy_document` | 10k neurons/day free, then paid |
| Workflows | `start_sales_report` (many steps, a 7-day wait) | 3,000 steps/day on free |
| Queues | `bulk_import_orders` (3 ops per message) | 10k ops/day free |

So a plain "count of calls" is unfair: a report costs far more than a `list_orders`. Hence **units**.

### Decisions (my pick first)

**Where plans and Stripe records live**
- *Control plane, D1 (pick).* Plan, subscription, Checkout sessions and processed event IDs in new tables in `stockroom-mcp-auth`, next to the `tenant` registry that already holds each company's tier. Reason: the webhook arrives with no signed-in company; in D1 it finds the company from the stored session ID with one lookup. Indus lives in its own Neon database, so a Neon billing table would be split across databases and the webhook would have to search them. Additive D1 migration only.
- *Neon, as the README says.* Fits "business data in Neon", but needs a cross-tenant lookup that RLS is built to stop (a bypass role or a security-definer function), and two databases.

**What we count**
- *Units per company per calendar month (pick).* Most tools 1 unit, `show_sales_dashboard` 1 (one call even though it runs 13 queries in one transaction: the customer asked one question), searches 2, `bulk_import_orders` 1 per 50 rows, `start_sales_report` 20. Free (never counted): `get_my_plan`, status reads (`get_report_status`, `get_import_status`, polled every 5 s by the task widget, which would otherwise eat the plan), and the app-only drill-down. Counted when the call starts; a call our limit refuses is not counted.
- *Plain call count.* Simplest to explain, but a report and a list cost the same, and widget polling burns the plan.

**The plans (test mode, numbers are a starting point)**

| Plan | Price | Units/month | Reports/month | Who changes it |
| --- | --- | --- | --- | --- |
| Free | 0 | 200 | 1 | default at sign-up |
| Pro | $29 | 3,000 | 10 | Stripe |
| Team | $99 | 15,000 | 50 | Stripe |
| Enterprise | contract | set per company | set per company | us, by hand (Indus, dedicated tier) |

**How someone upgrades**
- *Our own billing page, behind sign-in (pick).* Every upgrade path points at `https://<worker>/billing?plan=pro`: a URL-mode elicitation when the client supports it, otherwise a plain link in the tool result. That page checks the browser's Better Auth session is the same person and an owner or admin of the company, then our server creates the Stripe Checkout session for that company, stores its ID, and redirects to Stripe. Cancelling and card changes go to Stripe's hosted customer portal. This also satisfies the spec's phishing rule: the URL alone grants nothing.
- *Stripe Payment Links per plan.* No code, but Stripe can't know which company paid except from data the browser sends, which the README forbids trusting.

**ChatGPT's directory rules (challenge to the README)**

OpenAI's submission guidelines (section 5.1) say a listed plugin "must not display subscription plans, initiate new subscriptions, or promote upgrades"; it may say a feature needs another plan, and users may sign in to an existing paid account. So the README's in-chat upgrade is fine for a custom connector and for Claude's directory, but would be rejected in ChatGPT's directory.
- *A "listing profile" setting per Worker (pick).* `BILLING_UPSELL=on` (default) shows upgrade links and the upgrade elicitation; `off` keeps every check and limit but only says "this needs the Pro plan; an owner can change plans in Stockroom's account settings". A ChatGPT-listed deployment would run with `off`. Same code, no client sniffing.
- *Ignore it.* Build as the README says and note it in DISTRIBUTION.md.
- *Detect ChatGPT and hide upsells.* Works today, but it is client-specific behaviour AGENTS.md asks us to avoid, and breaks if the client name changes.

**Stripe from a Worker**
- *The official `stripe` package (pick, 23.2.0).* Runs on Workers with its fetch client; `constructEventAsync` verifies the signature with Web Crypto. Typed, and the signature check is Stripe's own.
- *Raw `fetch` + our own HMAC check.* No dependency, but we would be writing the security-critical part ourselves.

### Build order (prompts 3 to 7)

1. D1 migration: `billing_account` (org, plan, status, stripe ids, period end, `last_event_created`), `checkout_session` (session id → org, user), `stripe_event` (event id, processed at). Plans as code (`src/plans.ts`), Stripe price IDs as vars.
2. `/billing` page + `/stripe/webhook` route (signature, once per event ID, ignore older than applied, company only from the stored session or customer).
3. `CompanyUsage` Durable Object (`org:<orgId>`, migration tag v2), one wrapper on every tool like `limitWrites`, `get_my_plan` tool + small widget, upgrade elicitation (URL mode) + link fallback, cost confirmation (form) for `start_sales_report` when it uses over 10% of the month.
4. Run-time re-check: the import consumer and the report Workflow check the plan before each consequential step, so a cancellation stops queued work.
5. Billing attack tests (prompt 5 list), cross-tenant cases.
6. DISTRIBUTION.md: both directories' checklists, privacy policy and terms drafts, reviewer test account plan, screenshots.
7. Staging deploy, Stripe test-mode webhook pointed at staging, eval (tool wording changes), production via Approve, live test in Claude and ChatGPT.

### What Muhammad needs to do (later, not now)

- Create a Stripe account and stay in test mode (a sandbox). I'll make the git-ignored file and give a one-line `pbpaste` command for the secret key; never paste it in chat.
- Install the Stripe CLI (`brew install stripe/stripe-cli/stripe`) for local webhook testing, or we test webhooks on staging only.

### Muhammad's answers (2026-12-01 22:55 PKT) and the revised plan

- **Where plans live:** he challenged D1 ("for payments in the long term Neon makes more sense"). Accepted: billing is money (transactions, point-in-time restore, joins with sales for revenue reports), and D1 is an auth store near the free plan's 10-database limit. My only D1 argument was the webhook's company lookup, solved in Neon: billing tables live in the **shared** Neon database for every company (Indus's plan too; its sales stay in its own database), and one narrow database function maps a checkout session ID to a company; every write after that runs under RLS for that company.
- **What we count:** the README proposes three plans with monthly limits and counts calls; weighted units are our addition. His point: calls fail and repeat. Decided: calls refused before the tool runs (bad input, missing scope, our limit) are not counted; a call that fails through our fault (store down) gets its unit back; a retry that ran is counted. The free-tool list is one table in code.
- **Plans:** ok as proposed.
- **Domain:** payment never happens inside Claude or ChatGPT; they show a link to our `/billing` page (signed-in owner or admin), then Stripe's `checkout.stripe.com`. Customer Portal for cancel, switching plans, card, invoices.
- **OpenAI rules:** quoted 5.1 to him. A ChatGPT-listed build says which plan is needed, with no link. The per-Worker upsell switch stays.
- **Bug he reported:** signed in, the root page still shows the sign-in form (`web/main.tsx` falls through to SignIn and never checks the session). The root page becomes an account page (who you are, company, plan, usage, Billing, Sign out).
- **Stripe:** official `stripe` package. Stripe Billing Meters (Stripe counts and invoices usage) can't block a call in real time, so our Durable Object enforces; Meters kept for overage billing later. The Stripe MCP server is for agents operating Stripe, not our runtime.
- **Webhook trust (his):** both checks. We store the session ID against the company and set `client_reference_id` to our record's ID; both must match the stored record or the event is refused and logged.

Waiting for his "go".

## Prompt 3: questions (2026-12-01 23:20 PKT)

- Why the checkout POST only accepts our own origin. His answer: "because we add our url as callback url in stripe". Corrected: the callback is the webhook (Stripe to us). The origin check is against cross-site request forgery: another site making his signed-in browser POST to `/api/billing/checkout` with his cookie; browsers send `Origin`, and we accept only ours.
- A cancel created 10:01 arriving after a renewal created 10:05. His answer: ignored once the newer one was processed. Right; it is recorded in `stripe_events` as "stale".
- He asked why products are needed in Stripe. A subscription is charged against a price, which belongs to a product; Checkout, the portal's plan switch and invoices use the price IDs. Offered: a setup script with lookup keys (pick) or the dashboard by hand. Waiting.

## Prompts 4 and 5: questions (2026-12-01)

- Why the report test cancels before the run starts. His answer: "because we don't want to process payment?". Corrected: determinism. A cancel at a random moment races the run (publish may happen first), so the test would pass or fail by timing; cancelling first makes the plan check run after the cancel every time. Rule: test the guard, not the race; races get their own tests built to hit them (20 calls at once).
- What happens to an import's unwritten orders after an upgrade. His answer: it resumes, thanks to idempotency, when the user asks again. Half right: nothing resumes on its own; re-importing the same file writes only the missing orders, because (org_id, source_ref) is unique, so saved ones are skipped.

## Live test questions (2026-12-02 00:30 PKT)

- "How did the pop-up come if the server is stateless?" The pop-up is the response: the tool answers `input_required` (a question, or a link, plus a sealed `requestState`), the client shows it and calls the same tool again with the answer and the sealed note; the server checks the seal and acts. Memory travels in the request, sealed (2026-07-28 multi round-trip; step 16's confirmations).
- He found the wrong-account billing page (see NOTES): fixed by showing only the linked company or saying plainly that this account isn't in it.
