# Step 18: bootcamp feedback

Issue-ready findings for panaversity/learn-mcp.

## 1. Prompt 1 renames the Worker, but step 18 is the step that introduces production

- **Status:** open
- **Where:** `step-18-deploy-and-test/README.md`, prompt 1
- **Problem:** prompt 1 deploys a new `learn-mcp-step-18` Worker and Neon branch, like every step. Prompt 2 then plans staging and production. A learner ends up with three Workers (step-18, staging, production) and no clear answer to which one is "production" or which URL clients use.
- **Proposed fix:** in step 18, the copy prompt keeps the Worker name; prompt 2 decides that `learn-mcp-step-18` (or a stable name) is production and adds a `staging` environment beside it.

## 2. Free-plan D1 limit blocks a staging environment

- **Status:** open
- **Where:** `step-18-deploy-and-test/README.md`, prompt 2 ("separate D1 and Neon databases per environment"); `docs/costs-and-cleanup.md`
- **Problem:** steps 04 to 17 each create a D1 database when following the README; the free plan allows 10. By step 18 a learner who kept every step live has no room for a staging D1.
- **Evidence:** this fork, 2026-12-01: `wrangler d1 list` shows 10 databases.
- **Proposed fix:** say so in step 18 and in costs-and-cleanup, with the options (Workers Paid, or deleting an ungraded step's D1).
