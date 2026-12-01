# Step 18 discussion

Questions, answers and decisions, in order.

## Prompt 1: copy

The README's prompt 1 is out of date for this fork: it renames the Worker to `learn-mcp-step-18` and makes a `step-18` Neon branch. Since step 13 every step deploys to the one production Worker `stockroom-mcp` (decided 2026-11-30), so prompt 1 only copies. Step 18's new environment is **staging**, which gets its own Worker, D1, KV, queues, Workflow and Neon branches; that plan is prompt 2.

## After prompt 1: teach-back

**Q1. If staging shared production's D1, what could a staging test do to a real customer?**
Muhammad: it would be two domains and a shared database, a disaster.
Claude: right. Concretely: D1 holds users, sessions, OAuth clients, tokens and the signing keys. A staging test that deletes a member, or a staging D1 migration that goes wrong, would sign real customers out or remove them. And a token issued by staging would sit in the same tables as production's.

**Q2. Why does it matter that `cross-spawn` never reaches the Worker, and why still care?**
Muhammad: a bad advisory can end in a supply chain attack.
Claude: half right. Supply chain is the family, but this one is a specific bug: on Windows, a crafted argument passed to a batch file can run extra commands. It never runs in the Worker, so customers are safe. We still care because it runs where the secrets are: the laptop (`.env.neon`, the wrangler login) and CI (the Cloudflare token in step 18).

## Making room for a staging D1

Muhammad proposed deleting the old step D1 databases so only production and staging remain.
Muhammad picked **A** (delete steps 04 to 12's D1 databases and Workers, after exporting each D1 to a git-ignored .sql file).
