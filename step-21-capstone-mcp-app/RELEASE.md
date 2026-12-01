> **To be rewritten for Stockroom Inventory in Prompt I.** This file still describes the step 20 sales assistant (copied with the code in step 21). Its names, resources and threats are out of date: the sales tools, Durable Objects, Workflows, queues, Events, Skills and the dedicated tier were removed in Prompt E. Read SPEC.md and the code, not this file, until it is rewritten.

# Release checklist

How a change reaches Stockroom's customers, and how it is undone. The pipeline is `.github/workflows/step-20.yml` (since step 20 the only workflow that deploys; older steps' workflows only test); the environments are in ENVIRONMENTS.md; the manual check is CROSS-CLIENT-TEST-PLAN.md.

## Before you push

- [ ] `npm test` passes on the laptop (CI runs it again; a red test makes a deploy impossible).
- [ ] **Migrations are additive.** A new Neon or D1 migration only adds (tables, columns, indexes). A drop or rename waits for a later release, once no version you could roll back to still uses the old thing (*expand, then contract*). Durable Object tags only grow (`v1`, then `v2`).
- [ ] **Tool wording changed?** (`npm test` says so: the contract test fails.) Then `npm run test:update`, run `npm run evals` on the laptop, and commit the report in `evals/results/` with the change. CI refuses production for wording that has no passing report (`evals/needs-eval.ts`).
- [ ] **Migrations run before the push** (manual on purpose: Muhammad chose to keep database owner credentials off GitHub, 2026-12-02). A new Neon or D1 migration in this push? Run, from the step folder, before pushing: `npm run db:migrate:staging`, `npm run db:migrate:all:neon`, `npx wrangler d1 migrations apply stockroom-inventory-staging-auth --remote --env staging` and `npm run db:migrate:remote`. They are additive, so the code still live is unaffected. Then push; the quick live test in Claude (★ lines) is the signed-in check.
- [ ] Commit message says what changed, in a sentence a customer-facing person could read. That message is the changelog: `git log` per step, and each Cloudflare version carries `ci <commit>` so the dashboard says which commit it is.

## The release (what the pipeline does)

1. Push to `main`: **test** (every test, the cross-tenant suite included, the retrieval set).
2. **deploy-staging**: deploys `stockroom-inventory-staging`, then the live check (`scripts/smoke.ts`).
3. **eval**: the evidence gate (or the CI eval when `EVAL_IN_CI=true`).
4. Run CROSS-CLIENT-TEST-PLAN.md part A on **staging** (the ★ lines at least, in Claude and ChatGPT).
5. **Approve** in GitHub (Actions → the run → Review deployments → production → Approve and deploy). This is the release decision. Admins cannot skip it (`can_admins_bypass: false` on the environment, set after the first release went out through the bypass).
6. **deploy-production**, then the live check on production.
7. The ★ lines again on **production**.

## Gradual rollout (when a change is risky)

Cloudflare can send a share of traffic to the new version: upload without deploying (`npx wrangler versions upload`), then `npx wrangler versions deploy <new>@10% <old>@90%`, watch, then 100%. Not used by default: we have few customers, a 10% slice of almost nothing shows nothing, and a session can bounce between versions. Use it when there are enough requests for 10% to mean something.

## What to watch after a release (first 15 minutes)

Cloudflare dashboard → Workers & Pages → `stockroom-inventory` (OBSERVABILITY.md has the details):

- **Metrics:** error rate and wall time compared with the hour before.
- **Logs:** `event = tool_call` with `outcome = threw` (a bug) or `error` (a tool answered with an error); any new named event (`database_call_failed`, `tenant_refused`, `client_metadata_*`).
- **Traces:** one call of each changed tool; the spans should look like before (or faster).
- **Queues and Workflow:** `queue_batch` lines still arrive; the report Workflow's runs are not failing.

## Rollback (one step)

When production misbehaves after a release:

```bash
npx wrangler rollback --name stockroom-inventory --message "rollback: <why>"
```

With no version id it goes back to the **previous** version (or name one from `npx wrangler versions list --name stockroom-inventory`). It takes effect in seconds, needs no build, and does not touch data. Then fix forward on `main`; the next approved release replaces the rolled-back state.

Why it is safe:
- **Schema:** migrations are additive, so the older code still works on the newer schema. A rollback never needs a schema rollback.
- **Secrets and bindings** belong to the Worker, not the version: a rollback keeps them.
- **Durable Objects:** objects keep their data; only the code changes. A rollback across a DO migration (a new tag) is refused by Cloudflare, which is another reason tags only grow.
- **What it cannot undo:** data a bad version already wrote. That is what the audit log (`list_audit_log`) and Neon's point-in-time restore are for.

## Practice rollback

| Date | From | To | Time | Check after |
| --- | --- | --- | --- | --- |
| 2026-12-01 | 6fb71628 (ci cad6e78) | 9a5aeeb8 (step 17) | 8 s | live check 4/4 |
| 2026-12-01 | 9a5aeeb8 | 6fb71628 (roll forward) | 7 s | live check 4/4 |

## Alerting

Not set up yet (decided 2026-12-01: deferred). Today someone has to look. Next step: a Cloudflare notification on the Worker's error rate, or an OpenTelemetry backend that alerts.

