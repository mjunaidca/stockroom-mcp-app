# Stockroom Inventory: release checklist

How a change reaches Stockroom Inventory's customers, and how it is undone. The environments are in ENVIRONMENTS.md. The pipeline is `.github/workflows/step-21.yml`: on a push to `main` that touches `step-21-capstone-mcp-app/`, it type-checks and runs every test against a Postgres 17 service, deploys staging and runs the live check on it; the production deploy job waits behind the GitHub environment **"production"** (a person's approval) and the eval evidence gate.

## Before you push

- [ ] `npm run typecheck` and `npm test` pass on the laptop. CI runs both again; a red test makes a deploy impossible.
- [ ] **Migrations are additive.** A new Neon migration (`db/migrations/`) or D1 migration (`migrations/`) only adds tables, columns and indexes. A drop or rename waits for a later release, once no version you could roll back to still uses the old thing (expand, then contract). The runner (`db/migrate.ts`) refuses a migration file whose text changed after it ran: fix forward with a new numbered file.
- [ ] **A new company table calls `enable_company_rls`** and its keys start with `org_id`. `test/inventory/data-matrix.test.ts` fails if it doesn't, and its pinned list of tables and grants must be updated on purpose.
- [ ] **Tool wording changed?** `npm test` says so: "matches the recorded wording" in `test/contract.test.ts` fails. Then `npm run test:update`, run the behavioural eval on the laptop (`npm run evals`), and commit its report in `evals/results/` with the change. The pipeline refuses production for a wording that has no passing report (`evals/needs-eval.ts` hashes `test/__snapshots__/tools.json`).
- [ ] **Run migrations before the push** (a manual, checked step: database owner credentials stay off GitHub). From this folder, staging first:
  1. `npm run db:migrate:staging` (Neon, branch `staging`, owner address from `.env.staging`)
  2. `npm run db:migrate:remote:staging` (D1 `stockroom-inventory-staging-auth`)
  3. `npm run db:migrate:all:neon` (Neon, branch `main`, owner address from `.env.neon`)
  4. `npm run db:migrate:remote` (D1 `stockroom-inventory-auth`)

  Because they are additive, the code still live keeps working on the new schema. Add `-- status` to a Neon command to list what has run without applying anything.
- [ ] The commit message says what changed in a sentence a customer-facing person could read. Each Cloudflare version carries `ci <commit>`, so the dashboard says which commit it is.

## The release (what the pipeline does)

1. **Push to `main`.** The test job: `npm ci`, a fresh `stockroom_step21_test` database on the Postgres 17 service, `npm run typecheck`, `npm test` (the cross-tenant suite, the data matrix and the tool contract included).
2. **Deploy staging**, only if the tests passed: `CLOUDFLARE_ENV=staging npm run build && npx wrangler deploy` (what `npm run deploy:staging` runs), then the live check `node scripts/smoke.ts https://stockroom-inventory-staging.<subdomain>.workers.dev`. The live check needs no sign-in: `/mcp` without a token answers 401 pointing at this server's metadata; the metadata names this server (so a token for another environment is refused); a request from another site's Origin gets 403; `/version` reports the commit CI just deployed (CI deploys with `--var BUILD_SHA:<commit>`), so an old version still answering fails the check; the sign-in page loads.
3. **Eval gate** (the `eval` job, beside staging). `evals/needs-eval.ts` fingerprints the tool contract. If that wording has no committed passing report (and no passing CI run cached for it), the job fails and production can't start. With the repository variable `EVAL_IN_CI=true`, it instead runs the eval itself against a throwaway local server on the same migrations and demo data.
4. **Test staging by hand**, in Claude and ChatGPT, through the staging connector: check stock, review reorders, draft and submit a PO, receive a delivery, a confirmation, and an import.
5. **Approve** in GitHub (Actions → the run → Review deployments → production → Approve and deploy). This button is the release decision. The `staging` and `production` GitHub environments are shared with step 20's workflow, but each workflow deploys only its own Worker.
6. **Deploy production**: `npm run build && npx wrangler deploy` (what `npm run deploy:production` runs), then `node scripts/smoke.ts https://stockroom-inventory.<subdomain>.workers.dev`.
7. Repeat the hand test on production, read-only where possible.

Secrets are not part of a deploy: they were set once per Worker and a deploy never removes them.

## What to watch after a release (first 15 minutes)

Cloudflare dashboard → Workers & Pages → `stockroom-inventory` (details in OBSERVABILITY.md):

- **Metrics:** error rate and wall time compared with the hour before.
- **Logs:** `event = tool_call` with `outcome = threw` (a bug) or a jump in `error`; any `database_call_failed`, `tenant_refused` or `audit_write_failed`.
- **Traces:** one call of each changed tool; the `neon transaction` spans should look like before.
- **Queue:** `queue_batch` lines still arrive after an import, with `import_batch_done` and no `import_batch_retry` storm.

## Rollback (one step)

When production misbehaves after a release:

```bash
npx wrangler rollback --name stockroom-inventory --message "rollback: <why>"
```

With no version id it goes back to the previous version; or name one from `npx wrangler versions list --name stockroom-inventory`. It takes effect in seconds, needs no build and does not touch data. Then fix forward on `main`; the next approved release replaces the rolled-back state.

**Use only the name `stockroom-inventory`.** Never run a rollback with `--name stockroom-mcp`: that is step 20's Worker, a different product, still graded from its live URL.

Why it is safe:

- **Schema:** migrations are additive, so the older code still works on the newer schema. A rollback never needs a schema rollback. D1 migrations follow the same rule and are never rolled back either.
- **Secrets and bindings** belong to the Worker, not the version, so a rollback keeps them.
- **No Durable Objects**, so there is no migration tag that could block a rollback.
- **What it cannot undo:** data a bad version already wrote. Stock movements are append-only, so a wrong one is corrected with a new `adjusted` movement; `audit_log` shows who did what, by `request_id`; Neon's point-in-time restore is the last resort for the branch.

## Not set up yet

- **Alerting.** Someone has to look; a Cloudflare notification on the Worker's error rate is the next step.
- **Gradual rollout.** `npx wrangler versions upload` then `npx wrangler versions deploy <new>@10% <old>@90%` is possible, but with few customers a 10% slice shows nothing. Use it once traffic makes 10% meaningful.
