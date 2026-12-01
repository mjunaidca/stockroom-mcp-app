> **To be rewritten for Stockroom Inventory in Prompt I.** This file still describes the step 20 sales assistant (copied with the code in step 21). Its names, resources and threats are out of date: the sales tools, Durable Objects, Workflows, queues, Events, Skills and the dedicated tier were removed in Prompt E. Read SPEC.md and the code, not this file, until it is rewritten.

# Environments: dev, staging, production

The plan from step 18, prompt 2, decided with Muhammad on 2026-12-01 (DISCUSSION.md). A living document: later steps update it.

## The rule

**One codebase, configuration per environment.** The code never asks which environment it is in. Only the bindings, settings and secrets differ, and they live in `wrangler.jsonc` (ids, not secrets) and in Cloudflare (secrets).

## The three environments

| | dev | staging | production |
| --- | --- | --- | --- |
| Where | your laptop, `npm run dev` | Cloudflare | Cloudflare |
| Worker | local (workerd) | `stockroom-inventory-staging` | `stockroom-inventory` (unchanged) |
| URL | `http://localhost:8787` | `https://stockroom-inventory-staging.mjunaidca.workers.dev` | `https://stockroom-inventory.mjunaidca.workers.dev` |
| Sign-in database (D1) | local D1 | `stockroom-inventory-staging-auth` (new) | `stockroom-inventory-auth` (kept) |
| Settings cache (KV) | local | new namespace | step 07's namespace (kept) |
| Neon, shared tier | local Postgres | Neon project `stockroom-staging`, database `neondb`, built by our 16 migrations, demo companies seeded | the step 07 branch (kept) |
| Neon, Indus (enterprise) | local Postgres | same project, database `stockroom_indus` (same `stockroom_app` role) | Indus project (kept) |
| Hyperdrive | `localConnectionString` | two new configs, caching off, as `stockroom_app` | step 07's two configs (kept) |
| Queues | local | `stockroom-inventory-staging-imports`, `-events` and their DLQs | `stockroom-inventory-*` (kept) |
| Workflow | local | `stockroom-inventory-staging-sales-report` (names are account-wide) | `stockroom-inventory-sales-report` (kept) |
| Durable Objects | local | its own (a Worker's objects belong to it) | its own (kept, tag v1) |
| Rate limits | local | own namespace ids | `1601`, `1602` (kept) |
| Secrets | `.dev.vars` | own `BETTER_AUTH_SECRET`, `CONFIRM_KEY`, `WEBHOOK_SEAL_KEY` | unchanged; never re-put `BETTER_AUTH_SECRET` |
| Connector | Claude Code (evals) | its own connector in Claude and ChatGPT | the existing ones |

## Decisions

1. **Staging data: a new empty Neon project (`stockroom-staging`) built by our migrations, plus seeded demo companies and one marker customer each.** (First planned as schema-only branches; those would lose `schema_migrations` and the demo rows, see DISCUSSION.md.) No customer row reaches staging. Staging's sign-ins create new company IDs anyway, so a copy of production's rows would not line up.
2. **No custom domain yet.** Production's address is the token issuer and the MCP resource; changing it reconnects every client. Both stay on `workers.dev`.
3. **The first real change through the pipeline** (planned; moved to the backlog on the fast path, 2026-12-01): one Neon connection per request instead of one per `forTenant` (step 17's trace: about 240 of `add_to_order_draft`'s 311 ms are two connects). Staging first, compare traces, then production, then a practice rollback.

## Rules that keep rollbacks safe

- Neon migrations stay **additive** (add columns and tables; never drop or rename in the same release), so the previous code version still works on the new schema and a code rollback never needs a schema rollback.
- Durable Object migration tags only grow (`v1`, then `v2`...).
- D1 migrations: the same additive rule.

## Not decided here

Alerting: deferred (NOTES.md backlog). The CI gate: `.github/workflows/step-18.yml` and RELEASE.md.
