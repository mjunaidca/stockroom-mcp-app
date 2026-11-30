# Step 14 notes

Live `/mcp` URL: https://stockroom-mcp.mjunaidca.workers.dev/mcp

From step 13 to step 20 every step deploys to this one stable Worker.

## In my words

**Done when:**

**What I learned:**

-
-
-

## Local setup

- Local Postgres 17 with pgvector. Databases `stockroom_step14_dev`, `stockroom_step14_test`, `stockroom_step14_indus_dev`, `stockroom_step14_indus_test`.
- `.env` (local owner URLs + Workers AI token), `.env.neon` (same Neon databases as step 13: shared = branch `step-07` database `s6`, Indus = project `stockroom-indus`), `.dev.vars`. All git-ignored, copied from step 13.
- `npm run db:migrate:all && npm run db:app-role && npm run db:migrate:local`, then `npm test` and `npm run dev`.
- **Do not run `npm run db:app-role:neon`.** It resets the `stockroom_app` password the shared Hyperdrive configs hold and would cut steps 07 to 12 off.

## Progress

- Prompt 1 (copy), 2026-12-01: copied step 13 at tag `step-13-done` (3972460) with `git archive`, skipping README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, DEFENCE-CUES, screenshots, env files, `node_modules`, `.wrangler`, `dist`, `widgets/dist`. Kept the Worker name `stockroom-mcp` (steps 13 to 20 share it), D1 `stockroom-mcp-auth`, queues and the Workflow `stockroom-mcp-sales-report`. Renamed only the local database names (`step13` to `step14`) and the package description. No new Neon branch: steps 13 to 20 use the same Neon databases, migrations stay additive (latest 0012 on both). CI: `.github/workflows/step-14.yml`. Typecheck clean, 260 tests pass, `npm run eval:retrieval` passes.
