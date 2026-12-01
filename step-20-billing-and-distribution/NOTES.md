# Step 20 notes

Live `/mcp` URL: https://stockroom-mcp.mjunaidca.workers.dev/mcp (production)

Staging: https://stockroom-mcp-staging.mjunaidca.workers.dev/mcp

From step 13 to step 20 every step ships to this one stable Worker, through staging and the Approve button (step 18).

## In my words

**Done when:** _(Muhammad writes this)_

**What I learned:** _(Muhammad writes three lines at the end)_

## Local setup

- Local Postgres 17 with pgvector. Databases `stockroom_step20_dev`, `stockroom_step20_indus_dev`, `stockroom_step20_test`, `stockroom_step20_indus_test`, cloned from step 19's with `createdb -T`.
- `.env`, `.env.neon`, `.env.staging`, `.dev.vars` and the local D1 state: git-ignored, copied from step 19 (local database names changed to `step20`).
- `npm test`, `npm run dev`, `npm run evals`. `npm run deploy` goes to **staging**; production only through `.github/workflows/step-20.yml` and the Approve button.
- **Do not run `npm run db:app-role:neon`** (it resets the password production's Hyperdrive configs hold).

## Progress

- Prompt 1 (copy), 2026-12-01: see DISCUSSION.md. 397 tests pass, retrieval set passes.
- Prompt 2 (plan), 2026-12-01: DISCUSSION.md, six decisions waiting for Muhammad.
