# Step 12 bootcamp feedback

Issue-ready findings for panaversity/learn-mcp.

## 1. Prompt 1 points the connection string at `.dev.vars` and always asks for a new Neon branch

- **Where:** step-12 README, instruction 1.
- **Problem:** since step 06 the server reaches Neon through Hyperdrive, so there is no connection string in `.dev.vars` or a Worker secret to repoint. With additive migrations, reusing the previous branch is safe and avoids a new Hyperdrive config and password. Same as feedback #1 in steps 08 to 11.
- **Proposed fix:** "If this step's Neon migration is not additive, create a branch `step-12` and a Hyperdrive config for it; otherwise you may keep using step 11's branch."

## 2. Queue names must be unique per step, or step 13 steals step 12's messages

- **Where:** step-12 README, instruction 3 ("create an order-imports queue").
- **Problem:** a queue has exactly one consumer Worker. Step 13 starts from a copy of step 12's config, so if both steps bind a queue called `order-imports`, deploying step 13 either fails or moves the consumer away from step 12, whose imports then stop while it is still being graded. This breaks the bootcamp's own rule that earlier steps stay live.
- **Evidence:** https://developers.cloudflare.com/queues/configuration/configure-queues/ (one consumer per queue).
- **Proposed fix:** name them per step: `learn-mcp-step-12-order-imports` and `learn-mcp-step-12-order-imports-dlq`, and tell step 13's copy prompt to rename them.

## 3. A dead-letter queue with no consumer leaves the import "in progress" forever

- **Where:** step-12 README, instructions 3, 5 and 6.
- **Problem:** after the last retry a message moves to the dead-letter queue, but nothing tells the `imports` table, so `get_import_status` never says finished. Messages sitting in a dead-letter queue with no consumer are deleted after 4 days.
- **Evidence:** https://developers.cloudflare.com/queues/configuration/dead-letter-queues/ (checked 2026-11-30).
- **Proposed fix:** prompt 5 also adds a consumer for the dead-letter queue that marks those rows as failed ("could not be written after N tries") so every import ends.
