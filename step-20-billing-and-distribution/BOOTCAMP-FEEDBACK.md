# Step 20 bootcamp feedback

Issue-ready findings for panaversity/learn-mcp.

## 1. Prompt 1 assumes a new Worker and Neon branch per step

- **Status:** open
- **Where:** step 20 README, prompt 1
- **Problem:** By step 18 the bootcamp has a staging and a production environment with a promotion gate. Creating `learn-mcp-step-20` and a `step-20` Neon branch skips that pipeline, and billing tied to a throwaway Worker URL (Stripe webhook endpoint, directory listing) has to be redone for the real server.
- **Proposed fix:** From step 19 on, copy the code and ship through step 18's staging and production; point the Stripe test-mode webhook at staging.

## 2. In-chat upgrades conflict with ChatGPT's directory rules

- **Status:** open
- **Where:** step 20 README, prompts 4 and 6; "What you will build"
- **Problem:** OpenAI's plugin submission guidelines (section 5.1) say a listed plugin "must not display subscription plans, initiate new subscriptions, or promote upgrades", and may not link directly to a checkout page; digital subscriptions are not sold in ChatGPT. Prompt 4's upgrade link and URL-mode elicitation to Stripe Checkout would be rejected in ChatGPT's directory, though they are fine for a custom connector.
- **Evidence:** https://developers.openai.com/apps-sdk/app-submission-guidelines (checked 2026-12-01).
- **Proposed fix:** Teach a per-deployment setting that keeps the plan check and limits but drops upsells for a ChatGPT listing, and say so in prompt 6.

## 3. "Plans stored in Neon" needs a word on the webhook's company lookup

- **Status:** open (we kept Neon)
- **Where:** step 20 README, "What you will build"
- **Problem:** A Stripe webhook has no signed-in company, so finding the company from a stored session ID is a cross-tenant lookup that forced RLS blocks; dedicated-tier companies live in other Neon databases. The tenant registry (step 7) is the natural home for plan data.
- **Proposed fix:** Say that billing tables live in the shared database for every company, and show the narrow session-to-company lookup function the webhook uses before it sets the tenant.

## 4. Question for the bootcamp's issues (drafted, not posted): one auth D1 per step versus the free plan's 10

- **Status:** draft, for Muhammad to post at https://github.com/panaversity/learn-mcp/issues if he chooses
- **Title:** One auth D1 database per step reaches the Cloudflare free plan's limit of 10 by step 13. Which is intended?
- **Body:**

  > Each step from 04 creates its own Worker and its own D1 auth database (`learn-mcp-step-NN-auth`) so earlier steps stay live while they are graded. The Cloudflare free plan allows 10 D1 databases per account, so steps 04 to 13 use all ten and step 14 can't create one (we hit it at step 13, with staging still to come in step 18).
  >
  > What I did: from step 13 every step ships to one stable Worker (`stockroom-mcp`) with one auth D1; in step 18 I added a staging Worker with its own D1, and retired the step 04 to 12 Workers after exporting each D1 to a `.sql` file. Their NOTES now say the URL is retired and where the export is.
  >
  > Questions:
  > 1. Is "every step stays live at its own URL" meant to hold for all 21 steps? If so, should the steps say to use Workers Paid, or to share one auth D1 across steps (a `step` column, or one D1 with a table prefix per step)?
  > 2. If not, could the steps say from which step learners should move to one stable Worker (with staging from step 18), and how graders should judge retired steps (code and tags only?)
  > 3. Steps 05 to 20 have the same question for Neon branches (one per step on the free plan's branch limit).
  >
  > No secrets or account details in this issue; happy to share the exact wording of my NOTES change.
