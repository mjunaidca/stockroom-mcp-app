# Step 15 notes

Live `/mcp` URL: https://stockroom-mcp.mjunaidca.workers.dev/mcp

From step 13 to step 20 every step deploys to this one stable Worker.

## In my words

**Done when:**

**What I learned:**

-
-
-

## Local setup

- Local Postgres 17 with pgvector. Databases `stockroom_step15_dev`, `stockroom_step15_test`, `stockroom_step15_indus_dev`, `stockroom_step15_indus_test` (the two dev databases were cloned from step 14's with `createdb -T`, so they already have the seed data and migrations up to 0013).
- `.env`, `.env.neon`, `.dev.vars`: all git-ignored, copied from step 14 (local database names changed to `step15`). `.env.neon` points at the same Neon databases as steps 13 and 14.
- `npm run db:migrate:all && npm run db:app-role && npm run db:migrate:local`, then `npm test` and `npm run dev`.
- **Do not run `npm run db:app-role:neon`.** It resets the `stockroom_app` password the shared Hyperdrive configs hold and would cut steps 07 to 12 off.

## Progress

- Prompt 1 (copy), 2026-12-01: copied step 14 at tag `step-14-done` (dd4986f) with `git archive`, skipping README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, DEFENCE-CUES, screenshots, env files, `node_modules`, `.wrangler`, `dist`, `widgets/dist`. Kept the Worker name `stockroom-mcp`, D1 `stockroom-mcp-auth`, the queues and the Workflow. Renamed only the local database names (`step14` to `step15`) and the package description. No new Neon branch: steps 13 to 20 share the same Neon databases and migrations stay additive (latest 0013 on both). `compatibility_date` is `2026-11-30`, not today (`2026-12-01`): the pinned local runtime (workerd 1.20261123.1) refuses any date newer than 2026-11-30, so every test failed to start with today's date. CI: `.github/workflows/step-15.yml`. Typecheck clean, 278 tests pass, `npm run eval:retrieval` passes.
