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
