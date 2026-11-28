# Step 04: feedback for the bootcamp (panaversity/learn-mcp)

Things I found in this step that are out of date, unclear or worth improving. Each entry is written so it can be pasted into an issue at https://github.com/panaversity/learn-mcp/issues. This file is mine, not the bootcamp's. Every step folder has its own copy.

Status: **Open** = not reported yet, **Reported** = issue created (link added), **Fixed** = fixed upstream.

## 1. The copy prompt keeps the previous step's KV namespace id (again)

- **Status:** Open
- **Where:** `step-04-auth/README.md`, prompt 1. Same as Step 03 feedback #1.
- **Problem:** the copied `wrangler.jsonc` still binds `NOTES` to Step 03's namespace, so testing Step 04 would change the notes a grader sees in Step 03. This step also changes the key layout (`org:<orgId>:user:<userId>:note:<id>`), so sharing the namespace would leave Step 03's notes invisible to Step 04 and Step 04's notes invisible (but listed with odd keys) to Step 03.
- **Evidence (2026-11-28):** after copying, `kv_namespaces[0].id` in step 04 equals step 03's.
- **Proposed fix:** add to the copy prompt: "create a new KV namespace for this step (`npx wrangler kv namespace create learn-mcp-step-04-notes`, answering no when Wrangler offers to edit the config) and put its id in the NOTES binding."

## 2. Better Auth's MCP support has moved packages since the README was written

- **Status:** Open (to confirm in prompt 2)
- **Where:** `step-04-auth/README.md`, Learn first (Better Auth: MCP plugin, OAuth provider plugin) and prompt 4.
- **Problem:** `better-auth` 1.7.28 (2026-11-24) no longer ships an `mcp` plugin under `better-auth/plugins`. MCP support is now three packages: `@better-auth/mcp` (`mcp()`, built on `@better-auth/oauth-provider`, which it replaces, so the two must not be combined), `@better-auth/cimd` (Client ID Metadata Documents, with an `mcp-2026-07-28` profile) and the `jwt` plugin. Dynamic Client Registration is off unless you turn it on. The README links both the MCP and the OAuth provider plugin pages as if you use both.
- **Evidence (2026-11-28):** `npm view better-auth exports` has no `./plugins/mcp`; `@better-auth/mcp` 1.7.28 README and typings say "cannot be combined with a separate oauthProvider".
- **Proposed fix:** prompt 4 should name the three packages and say "do not add oauthProvider() as well".

## 3. Prompt 3 can't generate the schema before prompt 4 picks the plugins, and the CLI package changed

- **Status:** Open
- **Where:** `step-04-auth/README.md`, prompts 3 and 4.
- **Problem:** Better Auth's tables depend on the plugins (organization adds `organization`, `member`, `invitation`; the MCP and JWT plugins add 8 OAuth tables and `jwks`). Prompt 3 asks for the migrations before prompt 4 configures the plugins. Also, the CLI is now the `auth` package (`npx auth generate`); `@better-auth/cli` stops at 1.4.21 and pins `better-auth` 1.4.21. On Workers the config reads `env` from `cloudflare:workers`, which the CLI (running in Node) can't import.
- **Evidence (2026-11-28):** `npm view @better-auth/cli dist-tags` shows latest 1.4.21; `auth` 1.7.28 bins `auth` and `better-auth`.
- **Proposed fix:** in prompt 3, ask Claude to put the plugin list in a database-free options file shared by the Worker and a small CLI config, generate with `npx auth generate`, and apply with `wrangler d1 migrations apply`. Regenerate whenever plugins change.

## 4. Better Auth plus the MCP SDK crash at startup on Workers ("ZodLazy is not a constructor")

- **Status:** Open (an esbuild issue worth reporting upstream too)
- **Where:** any step that bundles `better-auth` 1.7 with `@modelcontextprotocol/server` 2.4 (step 04 on).
- **Problem:** Better Auth uses dynamic `import()` for its database dialects, which makes esbuild wrap zod as a lazily started module. The MCP SDK imports `zod/v4`, a re-export barrel that esbuild does not start, so the SDK's top-level `z.lazy(...)` runs before zod's classes exist and the Worker fails to start.
- **Evidence (2026-11-28):** `wrangler dev` prints `Uncaught TypeError: ZodLazy is not a constructor`; in the bundle, `init_zod()` runs at line ~91,685, after the SDK's `var JSONValueSchema = lazy(...)` at line ~80,883.
- **Proposed fix:** build with Vite (`@cloudflare/vite-plugin`), whose bundler does not have the bug; `vite build` output is deployed with `no_bundle`, so esbuild never re-bundles it. If a step must stay on plain `wrangler dev`/`wrangler deploy`, add `"alias": { "zod/v4": "zod" }` to `wrangler.jsonc` (the Vite plugin ignores that field and warns).
- **Update (2026-11-28):** this step moved to Vite for the React pages, so the alias was removed; `vite dev`, `vite build`, `vite preview` and the tests all start cleanly without it.

## 5. ChatGPT's CIMD document is blocked for local Worker fetches (not in production)

- **Status:** Open (documentation only)
- **Update (2026-11-28):** from the deployed Worker the same fetch works (authorize with ChatGPT's client ID redirects to sign-in), so only local testing is affected. Suggest a note in step 04: test ChatGPT against the deployed server, not `npm run dev`.
- **Where:** step 04, prompt 4 (CIMD).
- **Problem:** fetching `https://chatgpt.com/oauth/client.json` from `wrangler dev` returns a Cloudflare bot-challenge page (HTTP 403); the same URL from curl returns 200. If the deployed Worker is blocked too, ChatGPT can't connect through CIMD.
- **Evidence (2026-11-28):** a probe Worker printed `403`, `server: cloudflare`, a `__cf_bm` cookie and an HTML challenge.
- **Proposed fix:** pending the production check; if blocked, document a fallback (for example DCR limited to known redirect URIs).

## 6. No step sends email, so sign-ups are unverified and invites can't be delivered

- **Status:** Open
- **Where:** step 04 (sign-up), step 07 (`invite_member`), and the stack table in `AGENTS.md`.
- **Problem:** with Better Auth's email-and-password sign-in and no email service, `requireEmailVerification` must stay off, so anyone can sign up as `someone@client.com` without owning the inbox. Step 07's `invite_member` then has no way to deliver an invite, and accepting an invite by email match is only safe for verified emails. Password reset also needs email.
- **Evidence (2026-11-28):** no step README mentions an email service, verification or password reset.
- **Proposed fix:** add an email provider in step 07 (Cloudflare Email Sending from the Worker, or Resend), and turn on `emailAndPassword.requireEmailVerification`, `sendVerificationEmail`, `sendResetPassword` and the organization plugin's `sendInvitationEmail` together. Until then, say in step 04 that sign-ups are unverified.
