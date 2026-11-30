# Step 10 notes

Live `/mcp` URL: https://learn-mcp-step-10.mjunaidca.workers.dev/mcp (not deployed yet)

## In my words

**Done when:**

**What I learned:**
-
-
-

## Local setup

- Local Postgres 17 with pgvector. Databases `stockroom_step10_dev`, `stockroom_step10_test`, `stockroom_step10_indus_dev`, `stockroom_step10_indus_test`.
- `.env` (local owner URLs + Workers AI token), `.env.neon` (copied from step 09: shared = Neon branch `step-07` database `s6`, Indus = project `stockroom-indus`), `.dev.vars` (fresh `BETTER_AUTH_SECRET`). All git-ignored.
- `npm run db:migrate && npm run db:app-role && npm run db:app-role -- --db indus && npm run db:migrate:local`, then `npm test` and `npm run dev`.
- **Do not run `npm run db:app-role:neon` in this step.** It resets the `stockroom_app` password the shared Hyperdrive configs hold, and would cut steps 07 to 10 off from both databases.

## Progress

- Prompt 1 (copy), 2026-11-30: copied from step 09 (skipped README, NOTES, DISCUSSION, BOOTCAMP-FEEDBACK, the screenshots, `.env`, `.env.neon`, `.dev.vars`, `node_modules`, `.wrangler`, `dist`, `widgets/dist`; kept `widgets/`, `evals/`, `policies/`, `TENANCY.md`). Renamed to learn-mcp-step-10 everywhere (Worker, D1 name, scripts, McpServer name, CIMD User-Agent, BETTER_AUTH_URL, local database names). `compatibility_date` 2026-11-30 (today in UTC). Reuses step 07's two Hyperdrive configs and the `SETTINGS_CACHE` KV namespace; no new Neon branch. D1 id is a placeholder until `learn-mcp-step-10-auth` is created. `typecheck` now builds the widgets first (on a fresh copy it failed because `widgets/dist/manifest.json` did not exist yet). CI: `.github/workflows/step-10.yml`. Typecheck clean, 160 tests pass, `npm run eval:retrieval` passes.
- Prompt 2 (plan), 2026-11-30: plan and choices in DISCUSSION.md. Waiting for Muhammad's picks.
- Prompt 2 picks, 2026-11-30: A1 (table `company_playbook` in each company's Neon database, RLS), B3 (typed monthly target + up to 8 admin-named sections of up to 8 single lines), C1 (same skill address for every company, content per caller), D1 (playbook listed only when it exists; shared skill always), E1 (reuse the step-07 branch), F1 (copy accounts and both companies from step 09's D1 so he signs in, no re-seeding).
- Prompt 3 (the skill), 2026-11-30: `skills/monthly-sales-review/SKILL.md` (pin the month, load the playbook if present, five read-only calls in order, a 250-word review shape: headline, drivers, watch list, recommendations, sign-off checklist; rules: read only, no IDs, never invent numbers) and `references/widgets.md` (which screen for which follow-up, read only when needed). Checked with the SDK's `skillEntry`: valid, URI `skill://stockroom/monthly-sales-review/SKILL.md`, two files with sha256 digests. Not served yet (prompt 4).
