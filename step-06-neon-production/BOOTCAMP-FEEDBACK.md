# Step 06 bootcamp feedback

Issue-ready findings for panaversity/learn-mcp, step-06-neon-production/README.md.

## 1. The copy prompt puts the owner's connection string in the Worker

- **Status:** open
- **Where:** Build it with Claude Code, prompt 1 ("the connection string in .dev.vars and as a secret").
- **Problem:** Prompt 3 then says the Worker connects as a connector role through Hyperdrive. If the Step 05 `DATABASE_URL` (the owner, who can change the schema and may bypass RLS) stays in `.dev.vars` and becomes a Worker secret, the Worker holds a credential it never needs, and that is what lesson 19.10 gap 3 warns about.
- **Proposed fix:** in prompt 1, say "point the migration scripts at the new branch (not the Worker); from prompt 3 the Worker reaches Neon only through Hyperdrive as the connector role, so remove the DATABASE_URL secret."

## 2. Planted bug "a policy without WITH CHECK" doesn't leak

- **Status:** open
- **Where:** prompt 6, "plant three bugs (... a policy without WITH CHECK ...)".
- **Problem:** a `FOR ALL` policy with only `USING` also applies `USING` to new rows (PostgreSQL docs, CREATE POLICY: "If only a USING clause is specified, then that clause will be used for both USING and WITH CHECK cases"). So the planted bug is refused like the correct policy, and the matrix has nothing to catch.
- **Evidence:** in a scratch database, a forced `FOR ALL ... USING (org_id = current_setting(...))` policy refused `INSERT ... ('b', ...)` with tenant `a` ("new row violates row-level security policy"). The same policy with `WITH CHECK (true)` let it in.
- **Proposed fix:** plant "a policy whose WITH CHECK is `true`" (or a separate `FOR INSERT` policy with `WITH CHECK (true)`).

## 3. "A tool with no WHERE clause" can't be caught by a data matrix once RLS is on

- **Status:** open
- **Where:** prompt 6, the planted bugs.
- **Problem:** with RLS forced, a query missing its `org_id = $1` still returns only the caller's rows, so every data test passes. Book lesson 19.12 says the same (its bug 3 is "caught ONLY by the query check").
- **Proposed fix:** add to prompt 6: "and a query check that fails if any statement on a company table doesn't take the company as its first parameter", and say that this check, not the matrix, catches the first planted bug.

## 4. Prompt 3 doesn't say to make the connector role in SQL

- **Status:** open
- **Where:** prompt 3, "create a role for the server". Cloudflare's Neon guide for Hyperdrive also says to create the role in the Neon dashboard.
- **Problem:** Neon's "Manage roles" page says roles made in the Console, API or CLI join `neon_superuser`, which includes `BYPASSRLS` in projects created after 15 August 2023. A learner who follows Cloudflare's page gets a connector that skips every policy. Book lesson 19.8 warns about this, but the step doesn't.
- **Proposed fix:** "create the connector role with SQL in a migration (CREATE ROLE ... NOBYPASSRLS), never in the Neon console, and check `rolbypassrls` and neon_superuser membership in a test."

## 5. FORCE RLS plus a policy "for the connector role" locks the owner out

- **Status:** open
- **Where:** prompt 6, "a policy for the connector role".
- **Problem:** with FORCE and a policy `TO connector` only, the owner has no policy and is default-deny, unless it has BYPASSRLS. Neon doesn't document whether `neondb_owner` has it (the attribute isn't inherited through `neon_superuser` membership). So seed or data-fix scripts run as the owner may see nothing on Neon while working locally as a superuser.
- **Proposed fix:** either write the policy for all roles (no `TO`), as this fork does, with seed scripts that set `app.tenant_id`, or tell learners to check `SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user` on their branch.

## 6. Testing Hyperdrive locally needs a password in the URL

- **Status:** open (a note for the step, not a bug)
- **Where:** testing prompt 3 with `@cloudflare/vitest-plugin` 1.9.2.
- **Problem:** `miniflare.hyperdrives` (and `localConnectionString`) refuse a URL with no password ("You must provide a password"), even when the local Postgres uses trust auth.
- **Proposed fix:** mention it, and use a placeholder password that is not a secret.

## 7. A CIMD fetcher that "refuses redirects" must still let 304 through

- **Status:** open (found live 2026-11-29; it starts in step-04-auth, so it affects every later step)
- **Where:** step 04. Its README doesn't mention this. On Workers, Better Auth's CIMD plugin needs a fetcher you write yourself (its ready-made one needs Node's DNS), and refusing redirects is the natural safe choice. This fork's `src/auth/client-allowlist.ts` did exactly that, and any learner who writes the same fetcher will hit the same bug.
- **Problem:** a fetcher that refuses every 3xx also refuses `304 Not Modified`. chatgpt.com serves `/oauth/client.json` with `Cache-Control: public, max-age=300` and an `ETag`. After 5 minutes `@better-auth/cimd` 1.7.28 checks again with `If-None-Match`, gets 304, and the fetcher throws. ChatGPT sign-in then fails with `invalid_client: Failed to fetch metadata document (network error or redirect blocked)`. Sign-in works for 5 minutes after the first fetch, so a quick test passes and the bug shows up later. Claude was not affected.
- **Evidence:** `curl -sI https://chatgpt.com/oauth/client.json` shows the max-age and ETag. In `node_modules/@better-auth/cimd/dist/index.mjs`, `fetchClientMetadataDocument` sets `If-None-Match` and handles `status === 304`. After the fix, sign-in succeeded again past the 5-minute window.
- **Proposed fix:** add a note to step 04 (prompt 4 or the security-review prompt): "refuse redirects (301, 302, 303, 307, 308) but pass 304 through, because the CIMD plugin revalidates cached documents", and add a test for each case.
