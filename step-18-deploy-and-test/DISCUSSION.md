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
Done 2026-12-01 on his "del": exported first, then deleted the nine Workers and nine D1s. Steps 04 to 12 are now judged from code and tags only; any one can be brought back from git plus its `.sql` export (with a new secret, so its clients sign in again).

## Prompt 2: the plan

Shape (accepted): dev = laptop; staging = new Worker `stockroom-mcp-staging` with its own D1, KV, queues, Workflow, rate limits, secrets and Neon branches (shared + Indus) behind its own Hyperdrive configs; production = `stockroom-mcp`, untouched. One `wrangler.jsonc` with Wrangler environments: one codebase, configuration per environment.

- **Pick 1: A**, schema-only Neon branches plus seeded demo companies. No customer row reaches staging (checklist: no tenant data shared between environments); staging sign-ins make new company IDs anyway, so a full copy would not line up.
- **Pick 2: A**, keep `workers.dev` for both. Production's address is the token issuer; changing it reconnects every client.
- **Pick 3:** Muhammad could not follow the first explanation; re-explained (below).
- **Pick 3: A**, the one-connection-per-request fix is the first real change sent through staging, then production, then the practice rollback. (Re-explained as: one phone call to the warehouse with both questions, instead of two calls.)

Plan written to ENVIRONMENTS.md.

## After prompt 2: teach-back

**Q1. Why does "migrations only add" make a rollback one step?**
Muhammad: it breaks, as the database and the code contract will be broken.
Claude: right. Concretely: a release drops `orders.delivery_note`; we roll the code back; the old code still selects `delivery_note`, so every order call fails, and the rollback can't bring the column (or its data) back. Additive changes keep the old code's contract true. The pattern is **expand, then contract**: add the new thing in one release, move the code to it, and drop the old thing only in a later release, once no version you might roll back to still uses it.

**Q2. Why must the Workflow name change in staging but not the Durable Object?**
Muhammad: not sure.
Claude: a Workflow's `name` is unique across the whole Cloudflare account, so two Workers can't both own `stockroom-mcp-sales-report`. A Durable Object class belongs to the Worker that defines it: `stockroom-mcp-staging`'s `UserState` objects are a separate set from `stockroom-mcp`'s even with the same class and object names. Two shops can both have a locker "A1"; only one company in the city can be called "Stockroom Reports Ltd".

## Prompt 3: configure environments

**Correction to pick 1 (same goal, different mechanism).** A schema-only Neon branch would not work for us: our migration runner records what ran in `schema_migrations` (data, so not copied) and migration 0001 loads the demo company's rows (also data). On a schema-only branch the runner would re-run 0001 and fail, and the seed would find no demo company to copy. Staging instead gets a new empty Neon project (`stockroom-staging`, databases `neondb` and `stockroom_indus`) built by our 16 migrations from zero, as CI does. Still no customer row; it also proves the migrations rebuild the database from nothing.

**Safe default.** `npm run deploy` now deploys staging; production needs `npm run deploy:production`. The dangerous action must be named.

**A trap found:** `db/app-role.ts` always wrote the new password into `.env.neon`, whatever database it ran on. Now it writes to the file it was started with (`DB_ENV_FILE`).

## After prompt 3: teach-back

**Q1. Why can't a production sign-in work on staging, even with the same email?**
Muhammad: both databases are different.
Claude: right, and there are two locks, not one. The account and company live in production's D1, so staging has never heard of them. And even a stolen production token fails: it is signed with production's key (staging has its own `BETTER_AUTH_SECRET` and signing keys) and its audience is production's `/mcp` URL, which staging refuses.

**Q2. Why does `npm run deploy` go to staging, not production?**
Muhammad: you changed values, I guess.
Claude: not quite. It's about habit. `npm run deploy` is the command people type without thinking (every earlier step used it). If the short, habitual command hits customers, one tired moment ships an untested change to them. So the short command does the harmless thing, and production needs the longer `npm run deploy:production`, typed on purpose. Pattern: **safe default, dangerous action named explicitly** (like `git push --force` needing the extra word). From prompt 4, CI does production deploys anyway, behind an approval.

## Prompt 4: CI gate (options)

Muhammad asked: (1) why not a `staging` branch that deploys staging, with a merge to `main` deploying production? (2) Isn't running Claude Code headless in CI just config?
Claude: (1) Branch per environment vs one trunk with promotion of the same commit. The deciding question: is what reaches production exactly what staging ran? Branches drift (hotfixes on `main`), and a merge can produce code staging never ran; industry practice has moved to trunk-based delivery (DORA). For a solo developer with fast-forward merges both work; pick offered. (2) Three parts: Claude Code's sign-in in CI (`claude setup-token`, a GitHub secret: config); a server to test (a throwaway local server in CI on the test database); and a sign-in for that server (no browser in CI, but our tests already mint tokens). Doable; new option B′: run the eval in CI only when the tool contract snapshot changed.

**Picks (prompt 4):** one trunk with an Approve button (A); the eval runs in CI only when tool wording changed (B′); Pick 2 not answered, taken as A (unsigned live check after each deploy), the recommended default.

**Change (Muhammad, 2026-12-01 15:00):** "For now we can just disable evals in CI." The CI token for Claude Code could not be set up (the clipboard never held a valid `sk-ant-oat…` token). The eval job is now an **evidence gate** by default: if the tool wording's fingerprint has no committed passing report, the job fails and says to run `npm run evals` on the laptop and commit the report. The CI run stays in the workflow behind a repository variable, `EVAL_IN_CI=true`, for when the token works. So "disable" turns off where the eval runs, not the rule that unmeasured wording can't reach production.
