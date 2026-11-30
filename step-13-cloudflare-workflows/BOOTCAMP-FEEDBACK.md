# Step 13 bootcamp feedback

Issue-ready findings for panaversity/learn-mcp.

## 1. One D1 per step runs out on the free plan at step 13

- **Where:** AGENTS.md ("Each step deploys as its own Worker"), every copy prompt from step 05 on, `docs/costs-and-cleanup.md`.
- **Problem:** each step from 04 makes its own D1 auth database. The Workers Free plan allows 10 D1 databases per account, so the learner hits "You have reached the maximum number of D1 databases" when creating step 13's (04 to 13 is ten), and steps 14 to 21 can't follow the pattern at all.
- **Evidence:** `wrangler d1 create` error on 2026-11-30; https://developers.cloudflare.com/d1/platform/limits/.
- **Proposed fix:** say it in the roadmap and costs guide, and offer a path: from a chosen step, deploy each step to one stable Worker (a Wrangler environment with its own long-lived D1), or delete old steps' databases after grading, or use Workers Paid.

## 2. Prompt 1 still asks for a new Neon branch and a connection string in `.dev.vars`

- **Where:** step-13 README, instruction 1.
- **Problem:** same as feedback #1 in steps 08 to 12: since step 06 Neon is reached through Hyperdrive, and with additive migrations reusing the previous branch is safe.
- **Proposed fix:** "If this step's Neon migration is not additive, create a branch `step-13` and a Hyperdrive config for it; otherwise keep step 12's."
