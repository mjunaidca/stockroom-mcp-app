# Step 05: feedback for the bootcamp (panaversity/learn-mcp)

Things I found in this step that are out of date, unclear or worth improving. Each entry is written so it can be pasted into an issue at https://github.com/panaversity/learn-mcp/issues. This file is mine, not the bootcamp's. Every step folder has its own copy.

Status: **Open** = not reported yet, **Reported** = issue created (link added), **Fixed** = fixed upstream.

## 1. The copy prompt keeps Step 04's D1 database, KV namespace and auth URL

- **Status:** Open
- **Where:** `step-05-relational-databases/README.md`, prompt 1. Same family as Step 03 and Step 04 feedback #1.
- **Problem:** the copied `wrangler.jsonc` still binds `DB` to Step 04's D1 database, `NOTES` to Step 04's KV namespace, and sets `BETTER_AUTH_URL` to the step-04 address. Deploying Step 05 as copied would sign users into Step 04's database and issue tokens whose issuer is the step-04 Worker, so the step-05 `/mcp` would reject them. Skipping `.dev.vars` (correctly) also makes `npm run typecheck` fail, because `wrangler types` reads secret names from it (`Property 'BETTER_AUTH_SECRET' does not exist on type 'Env'`).
- **Evidence (2026-11-28):** after copying, `d1_databases[0].database_id` and `kv_namespaces[0].id` equal step 04's, and `npm run typecheck` fails until `.dev.vars` exists.
- **Proposed fix:** add to the copy prompt: "set BETTER_AUTH_URL to this step's workers.dev address, create a new D1 database for this step (`npx wrangler d1 create learn-mcp-step-05-auth`, answering No when Wrangler offers to edit the config) and apply the auth migrations to it, generate a new BETTER_AUTH_SECRET in a fresh .dev.vars from .dev.vars.example, and drop the NOTES binding since this step replaces notes."

## 2. Prompt 2 leaves the driver open, though Neon's docs now point one way

- **Status:** Open
- **Where:** `step-05-relational-databases/README.md`, prompt 2.
- **Problem:** "Recommend a Postgres driver that works on Cloudflare Workers" lets Claude pick the Neon serverless driver. Step 06 then adds Hyperdrive, and Neon's docs say not to use the serverless driver with Hyperdrive, so learners rewrite their data layer one step later.
- **Evidence (2026-11-28):** https://neon.com/docs/guides/cloudflare-workers (updated 2026-11-16): "When using Hyperdrive with Neon, always use native Postgres drivers like node-postgres (pg) or Postgres.js instead of the Neon serverless driver."
- **Proposed fix:** name `pg` in prompt 2 ("use node-postgres (pg), which Step 06 keeps when it adds Hyperdrive"), and add the Neon guide to Official docs.

## 3. node-postgres on Workers: an unhandled "socket has been closed" after client.end()

- **Status:** Open
- **Where:** Steps 05 and 06, any `pg` Client created per request.
- **Problem:** after `await client.end()`, pg-cloudflare 1.4.1 rejects a pending read with `TypeError: This socket has been closed`, re-emitted as an `error` event. With no `error` listener on the Client, that becomes an unhandled rejection. In vitest it shows as 38 errors, even though every test passes.
- **Evidence (2026-11-28):** `pg` 8.23.1, `pg-cloudflare` 1.4.1, `@cloudflare/vitest-plugin` 1.9.2. Fixed by `client.on("error", ...)`, ignoring errors while closing.
- **Proposed fix:** a one-line note in Step 05 (or in prompt 3): "attach an error listener to every pg Client".

## 4. The steps don't say where tests get a Postgres from

- **Status:** Open
- **Where:** Step 05 (and every later step with database tests). The checklist asks that "the migrations run cleanly on a fresh Neon branch", but nothing says what `npm test` should run against.
- **Problem:** without guidance, tests either hit the learner's Neon dev branch (slow, shared, and it fails offline) or mock the database (which hides SQL bugs, such as the ambiguous column this step's tests caught).
- **Proposed fix:** recommend a test database that the test run owns and rebuilds from the migrations: a local Postgres, or a Neon branch per CI run (`neonctl branches create`, deleted afterwards).

## 5. Prompts 4 and 5 say "run it on my dev branch", but the Neon branches come from prompt 2

- **Status:** Open
- **Where:** prompts 2, 4 and 5.
- **Problem:** prompt 2 asks Claude to create the step-05 and dev branches, but Claude can only do that with Neon API access (a connector or `neonctl` signed in as the learner). Where it has none, the learner has to make them by hand, and the step doesn't say how.
- **Proposed fix:** in instruction 2, have the learner create the branches in the Neon console (Branches, New branch, parent step-05), or with `npx neonctl branches create --name dev --parent step-05`.
