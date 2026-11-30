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
- Prompt 4 (serve it), 2026-11-30: `src/skills.ts` builds a `SkillSource` per request (list, get, read) for the SDK's `SkillsExtension` (`@modelcontextprotocol/server/ext/skills`, already in 2.4.0), attached in `createServer` before any request is handled. The skill files are bundled with `?raw`; `skillEntry` computes the sha256 digests. `cacheScope: "private"`, `ttlMs: 0` (sent only on 2026-07-28 requests). Skill files stay out of `resources/list`; the extension adds one resource template, `skill://stockroom/{+path}`. `test/skills.test.ts` (6): listed with both files and private, identical for two companies, `skills/get` matches and an unknown skill is -32602, every file's digest and size match, every tool the skill names exists, no `skill://` in `resources/list`. `modernRpc` test helper speaks 2026-07-28. Cross-tenant suite updated for the template (failed on purpose first: it asserted no templates). 166 tests pass.
- Prompt 5 (company playbook), 2026-11-30, picks H1 J1 L1: migration `0010_company_playbook.sql` (additive: one table, forced RLS, SELECT/INSERT/UPDATE for the connector, no DELETE; applied locally to both databases, NOT yet on Neon). `src/playbook.ts`: input schema with a character allowlist (letters in any script, digits, space, `. , ; : ( ) % / - ' & +`; one line; 200 chars; titles 60; 8 sections of 8 lines), `getPlaybook` / `replacePlaybook` under `forTenant`, `renderPlaybookSkill` (our fixed rules first, then "## Company data (quoted)" with every admin line in double quotes; no timestamp or user ID in the text, so the digest changes only when the playbook does). `src/skills.ts` adds the caller's playbook to the skill source when it is not empty, read from Neon on every call. Tools `get_company_playbook` (any member, read-only) and `update_company_playbook` (admins, replaces the whole playbook, destructive + idempotent, logs only the shape). Tests: `test/playbook.test.ts` (8: not offered until saved, member refused, members offered it, bad lines refused (line break, #, backtick, quote, tag, link, @, too long, too many), Urdu kept, injected instruction only quoted below the data heading, digest changes on change and not on the same save, clearing removes it); cross-tenant suite: both companies save playbooks with their markers plus a stray Alpha playbook in Indus's database; list/get/read and get_company_playbook never show the other's marker, guessed addresses with the other's ID refused, the WHERE-removed test covers the skill. Guard tests updated on purpose (14 tables, three new grants, two new tools). 178 tests pass, eval passes.
