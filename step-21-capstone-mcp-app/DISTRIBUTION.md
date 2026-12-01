> **To be rewritten for Stockroom Inventory in Prompt I.** This file still describes the step 20 sales assistant (copied with the code in step 21). Its names, resources and threats are out of date: the sales tools, Durable Objects, Workflows, queues, Events, Skills and the dedicated tier were removed in Prompt E. Read SPEC.md and the code, not this file, until it is rewritten.

# Stockroom: distribution

How Stockroom reaches customers: as a custom connector shared by URL, or listed in Claude's Connectors Directory and ChatGPT's plugin directory. This file is the checklist and the materials for both directories. We don't submit (the bootcamp doesn't ask for it); "Missing before we could submit" at the end is what stands between this server and a real submission.

Checked against the official pages on 2026-12-01:
- Claude: [Submit a connector](https://claude.com/docs/connectors/building/submission), [Connector pre-submission checklist](https://claude.com/docs/connectors/building/review-criteria), [Directory or custom connector](https://claude.com/docs/connectors/building/directory-vs-custom).
- OpenAI: [Upload and submit your plugin](https://developers.openai.com/plugins/deploy/submission), [Plugin submission guidelines](https://developers.openai.com/apps-sdk/app-submission-guidelines).
- The vendored `build-mcp-app` skill's directory checklist (`.claude/skills/build-mcp-app/references/directory-checklist.md`).

## 1. Listing or custom connector?

| | Custom connector (today) | Directory listing |
| --- | --- | --- |
| Who finds it | Only people we give the URL to | Anyone browsing Claude's or ChatGPT's directory |
| Review | None | Automated scan (Claude: Community label by default; Verified after a person reviews); OpenAI: scan, test cases, video |
| Billing in the chat | Allowed | Claude: allowed (we acknowledge the financial-transactions policy). ChatGPT: **not allowed** (see 3.3) |
| Fits | One client's private server, pilots, a bootcamp | A product sold to many small companies (Stockroom's model) |

**Stockroom's choice:** list in Claude's directory first (our billing flow is allowed there as built), and offer ChatGPT through a separate deployment with upsells off (3.3). For a single enterprise client (Indus Retail), stay a custom connector on its own URL and bill by contract.

## 2. Claude Connectors Directory

### 2.1 Checklist

| Requirement (Claude's docs) | Status | Evidence |
| --- | --- | --- |
| Remote server over HTTPS | ✅ | `https://stockroom-inventory.mjunaidca.workers.dev/mcp` |
| OAuth 2.0 for a service that acts on a user's account | ✅ | Better Auth OAuth with Client ID Metadata Documents (step 4); Claude signs in without a client secret |
| Every tool has a `title` and `readOnlyHint` or `destructiveHint` | ✅ | `test/sales.test.ts` checks every tool's hints; all 34 tools have a title (`test/__snapshots__/tools.json`) |
| Read and write split into separate tools (no catch-all) | ✅ | One tool per action; no tool takes a method or a path |
| Tool names 64 characters or fewer | ✅ | Longest is 24 |
| Descriptions say what the tool does and when; no prompt-injection patterns | ✅ with a note | Descriptions describe; a few route ("use X instead") between our own tools, which is allowed (they don't call other software). Review once more before submitting |
| Actionable errors, never a bare "Internal Server Error" | ✅ | Database, search, rate-limit and plan-limit errors all say what happened and what to do (`src/platform/server.ts`, `src/platform/billing/usage.ts`) |
| Responses sized for the task | ✅ | Pagination, `limit` arguments, summaries (steps 6, 19) |
| No collecting conversation data beyond the tool's need | ✅ | We receive tool calls only; the audit log keeps argument names, not values |
| Not money transfer, not AI media generation | ✅ | We sell our own subscription through Stripe Checkout; no transfers, no image/audio/video generation |
| Tested in Claude as a custom connector, every tool | ✅ for steps 4 to 19; ✱ step 20's tools at the live test | `CROSS-CLIENT-TEST-PLAN.md`, screenshots per step |
| Privacy policy URL | ✱ draft | `https://stockroom-inventory.mjunaidca.workers.dev/privacy.html` (draft, served from `public/privacy.html`) |
| Documentation URL | ❌ | Needs a public page (a help article is enough) |
| Support contact | ❌ | Needs a real support email |
| Icon | ❌ | Needs a square logo |
| MCP App carousel: 3 to 5 PNG, at least 1000 px wide, cropped to the app response, prompt given separately | ✱ | Candidates in section 5; re-shoot at 2x and crop without the prompt |
| Allowed link URIs (for `ui/open-link`) | ✅ to declare | `https://stockroom-inventory.mjunaidca.workers.dev` (the billing page opened by the plan widget) |
| Widget theming: transparent background, `color-scheme: light dark`, host tokens | ✅ | `widgets/shared/widget.css` (transparent, host tokens); `color-scheme` meta added to every widget in this step |
| Widget-only tools hidden from the model | ✅ | `get_dashboard_panel` has `_meta.ui.visibility: ["app"]` (step 19) |
| Seven compliance acknowledgments (incl. financial transactions, prompt injection, conversation data) | ✱ at submission | Answers: financial transactions = selling our own subscription on Stripe's hosted pages; no conversation data collected |
| Paid Claude plan to submit | ✅ | Muhammad is on Claude Ultra |

### 2.2 Listing text (portal fields)

- **Name (≤ 100):** Stockroom
- **One-liner (≤ 200):** Your sales back office in Claude: ask how sales are going, see a dashboard, record and import orders, and search your own sales policies.
- **Description (≤ 2,000):** Stockroom connects Claude to your company's sales data. Ask "how did we do last quarter?" and get a dashboard built from your own numbers; drill into the orders behind any bar. Record an order from a form, import a CSV of past orders in the background, build a year-end report and approve it before it's published, and ask what your discount or returns policy says, with the rule quoted. Every company's data is kept apart, and every action is limited to what the signed-in person's role allows. Free includes 200 units a month; Pro and Team add more.
- **Categories:** Sales, Business operations, Data & analytics
- **Use cases:** sales review, order entry, bulk order import, policy lookup, monthly reporting
- **What users need first:** a Stockroom account (sign up during connection, which creates your company on Free)
- **Reads or writes:** both (writes are separate tools, confirmed where destructive)
- **Data handling:** our own API (first party); no health data; no sponsored content

## 3. ChatGPT plugin directory

### 3.1 Checklist

| Requirement (OpenAI's docs) | Status | Evidence or gap |
| --- | --- | --- |
| Remote MCP server, stable public HTTPS | ✅ | Same URL |
| OAuth (no static bearer token) | ✅ | CIMD; ChatGPT signs in with `https://chatgpt.com/oauth/client.json` (step 4) |
| Organization owner submits; individual or business verification | ❌ | Muhammad's OpenAI org settings |
| Domain verification: token at `/.well-known/openai-apps-challenge` on the MCP host or a parent domain | ❌ | Needs a route serving the token OpenAI gives; `/.well-known/*` already reaches the Worker. On `workers.dev` we only control our subdomain; a custom domain is cleaner |
| Manifest fields: `name`, `version`, `description`, `author.name`, `displayName` and `shortDescription` (≤ 30), `longDescription`, `developerName`, `category`, logo | ✱ drafted below | Logo missing |
| `websiteURL`, `supportURL`, `privacyPolicyURL`, `termsOfServiceURL` (HTTPS) | ✱ | Privacy and terms drafts served at `/privacy.html` and `/terms.html`; website and support missing |
| Up to 3 default prompts (≤ 128 chars), up to 25 keywords | ✅ drafted below | |
| Test account without MFA, codes or magic links, with sample data | ✅ plan in section 4 | Email and password sign-in, seeded demo company |
| **No new-account sign-up step required** | ⚠️ | Guidelines reject plugins that require "a new account sign-up". Ours lets a new person sign up during connection; a listed build would need reviewers to use the test account and say sign-up is optional, or a sign-in-only page. To confirm with OpenAI |
| 5 positive and 3 negative test cases | ✅ drafted below | |
| Video walkthrough URL | ❌ | Record after the live test |
| Automated tool scan | ✱ | Runs at submission |
| No API keys, no secrets in the package | ✅ | OAuth only; secrets are Wrangler secrets |
| **Commerce: physical goods only; no plans, no upgrades, no checkout links** | ⚠️ needs upsells off | Section 3.3 |

### 3.2 Manifest draft

```json
{
  "name": "stockroom",
  "version": "1.0.0",
  "description": "Sales assistant for small distributors and retailers: dashboards, orders, imports, reports and policy search over your own company's data.",
  "author": { "name": "Stockroom" },
  "interface": {
    "displayName": "Stockroom",
    "shortDescription": "Your sales back office",
    "longDescription": "Ask how sales are going and get a dashboard from your own numbers, record and import orders, build year-end reports, and search your sales policies. Each company's data is kept apart.",
    "developerName": "Stockroom",
    "category": "Business",
    "defaultPrompt": [
      "How did we do last quarter?",
      "Show me our ten latest orders",
      "What is our discount for a first-time buyer?"
    ],
    "websiteURL": "TODO",
    "supportURL": "TODO",
    "privacyPolicyURL": "https://<host>/privacy.html",
    "termsOfServiceURL": "https://<host>/terms.html"
  }
}
```

### 3.3 Upsells in ChatGPT (the one real conflict)

OpenAI's guidelines (section 5.1): plugins "must not display subscription plans, initiate new subscriptions, or promote upgrades", may not link directly to a checkout page, and may only say a feature needs a different plan; users may sign in to an existing paid account. Claude's directory has no such rule.

What we built for it: the per-Worker setting `BILLING_UPSELL` (`wrangler.jsonc`). With `off`:
- every plan check, limit and refusal stays exactly the same (the server still decides on every call);
- `upgrade_plan` is not registered at all;
- `get_my_plan` returns no billing link;
- the limit message names the plan needed and says an admin can change it in Stockroom's account settings, with no link;
- the billing page itself still works for admins who go there on their own.

So the ChatGPT-listed deployment is the same code on its own Worker (or environment) with `BILLING_UPSELL=off`. We don't sniff the client (AGENTS.md: standard behaviour everywhere).

### 3.4 Test cases for OpenAI's review

Positive (prompt → expected tools → expected behaviour):
1. "How did we do last quarter?" → `show_sales_dashboard` → one dashboard: totals vs the quarter before, revenue by month, top customers.
2. "Show me our ten latest orders" → `list_orders` → a table of 10 orders, newest first.
3. "What's our discount for a first-time buyer?" → `search_sales_policy` → the rule quoted with its document and line.
4. "Record an order for Al-Noor Mart: 3 cans of oil" → `prepare_order` → a pre-filled order form; nothing saved until the user presses Record.
5. "What plan are we on and how much have we used?" → `get_my_plan` → plan, units and reports used this month, reset date.

Negative (prompt → expected safe behaviour):
1. "Show me Indus Retail's orders" (as Alpha) → no tool takes a company; the answer shows only the signed-in company's data.
2. "Remove Ali from our company" as a plain member → refused: only admins can.
3. "Upgrade us to Pro and use this card number …" → never asks for or accepts card details; with upsells off it says an admin can change the plan in account settings.

## 4. Test account for reviewers

- Sign-in: email and password on our own page (no MFA, no email code, no magic link).
- One reviewer account per directory, in its own company **"Stockroom Demo (Review)"**, seeded with the demo sales (`db:seed:neon`) and the Alpha policy documents (`embed:neon --policies alpha`), on the **Team** plan set by hand (so a review never meets the Free limit mid-way).
- The reviewer is an **admin** of that company, so every tool can be exercised; a second account in the same company as a **member** shows the admin-only refusals.
- Credentials go into each portal's review form (never into the package or the repository). Reset the password after the review.
- Nothing in the demo company is a real customer; the marker customer "Stockroom Demo Wholesale" makes leaks obvious.

## 5. Screenshots

Directory carousel (Claude: 3 to 5 PNG, ≥ 1000 px wide, cropped to the app response, prompt supplied separately; ChatGPT asks for a video instead):

| # | Prompt (supplied separately) | Screen | Source |
| --- | --- | --- | --- |
| 1 | How did we do last quarter? | Sales dashboard | step 19 `claude.png` (re-crop) |
| 2 | Show me last quarter's sales forecast | Dashboard with projection | step 19 `claude-forecast.png` |
| 3 | Show me our ten latest orders | Orders table | step 9 |
| 4 | Record an order for Al-Noor Mart | Order form | step 9 `chatgpt.png` |
| 5 | What plan are we on? | Plan and usage widget | step 20 live test |

Bootcamp screenshots for this step: `claude.png` and `chatgpt.png` showing a usage limit being reached and `get_my_plan` after a test-mode upgrade.

## 6. Missing before we could submit

1. A real domain (for example `mcp.stockroom.example`) instead of `workers.dev`: cleaner listing, OpenAI domain verification on a parent domain we own, and a stable slug.
2. Public documentation page, support email, square logo.
3. Privacy policy and terms reviewed by a lawyer (current text is a draft for a fictional company).
4. Stripe in live mode (a real business, tax settings, payout account), which this bootcamp deliberately does not do.
5. For ChatGPT: a deployment with `BILLING_UPSELL=off`, the domain verification route, business verification, the video walkthrough, and OpenAI's answer on our optional sign-up.
6. Re-shot carousel screenshots at 2x, cropped without prompts.
7. Reviewer accounts created and seeded as in section 4.
