# Step 17 notes

Live `/mcp` URL: https://stockroom-mcp.mjunaidca.workers.dev/mcp

From step 13 to step 20 every step deploys to this one stable Worker.

## In my words

**Done when:** (Muhammad writes this)

**What I learned:** (Muhammad writes three lines at the end)

## Local setup

- Local Postgres 17 with pgvector. Databases `stockroom_step17_dev`, `stockroom_step17_indus_dev` (cloned from step 16's with `createdb -T`, so they have the seed data and migrations up to 0016), and `stockroom_step17_test`, `stockroom_step17_indus_test` for the tests.
- `.env`, `.env.neon`, `.dev.vars`: all git-ignored, copied from step 16 (local database names changed to `step17`). `.env.neon` points at the same Neon databases as steps 13 to 16.
- `npm run db:migrate:all && npm run db:app-role && npm run db:migrate:local`, then `npm test` and `npm run dev`.
- **Do not run `npm run db:app-role:neon`.** It resets the `stockroom_app` password the shared Hyperdrive configs hold and would cut steps 07 to 12 off.

## Progress

- Prompt 1 (copy), 2026-12-01: copied step 16 at tag `step-16-done` (c62e466) with `git archive`, skipping README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, the screenshots, env files, `node_modules`, `.wrangler`, `dist`. Kept SECURITY.md and TENANCY.md (living documents). The README's new Worker (`learn-mcp-step-17`) and new Neon branch are superseded by the standing decision that steps 13 to 20 deploy to `stockroom-mcp` and share its D1, queues, Workflow and Neon databases (migrations stay additive; latest is 0016 on both). Renamed only the local database names (`step16` to `step17`) and the package description. `compatibility_date` stays `2026-11-30`. CI: `.github/workflows/step-17.yml` (also fixes step 16's watch path, which named `step-15.yml`). Typecheck clean, 361 tests pass, `npm run eval:retrieval` passes.

## Backlog (carried over from step 16, not step 17 work)

- `prepare_order` and the order form have no delivery-note field (the injected note is only proven in tests).
- Consent-page tick boxes for the three scopes.
- Webhook DNS rebinding (R8, accepted risk): our own DNS check.
- A sweep for events whose queue send failed.
- An `audit_log` retention job (needs the owner role; the Worker can't delete).
- The 12 expected but noisy test errors (`vitest.config.ts`).
- Live finding: ChatGPT answers "anything new?" with `list_orders`, not `list_recent_events`. A ready-made first eval case.
