# Bootcamp feedback: Step 07

Issue-ready findings for panaversity/learn-mcp.

## 1. Prompt 1 points the connection string at `.dev.vars`, but step 06 moved it out

- **Status:** open
- **Where:** step-07-multi-tenancy/README.md, prompt 1
- **Problem:** the prompt says to put the new branch's connection string "in .dev.vars and as a secret". From step 06 the Worker has no connection string at all: it reaches Postgres only through the Hyperdrive binding, and the owner's address lives in a file only the db scripts read. Following the prompt literally would put an owner-role address back into the Worker's environment, undoing step 6's least-privilege split. It also only asks to rename the Worker, while the D1 database name, the npm scripts, the McpServer name and BETTER_AUTH_URL all carry the step number too.
- **Proposed fix:** "Create a Neon branch step-07 from step-06, run the migrations and the connector-role script against it, and create a new Hyperdrive config (caching disabled) for it. Rename every step-06 name (Worker, D1 database, scripts, server name, BETTER_AUTH_URL)."

## 2. `tests/tenancy/` vs the existing `test/` folder

- **Status:** open
- **Where:** step-07-multi-tenancy/README.md, "What you will build" and prompt 7
- **Problem:** every earlier step keeps tests in `test/` (the vitest config includes `test/**/*.test.ts`). A new `tests/` folder beside it is confusing and is not picked up by the copied config.
- **Proposed fix:** say `test/tenancy/`.

## 3. "invite_member and remove_member using Better Auth's organization plugin": its APIs need a browser session

- **Status:** open
- **Where:** step-07-multi-tenancy/README.md, prompt 5
- **Problem:** `auth.api.createInvitation` and `auth.api.removeMember` run Better Auth's session middleware, but an MCP tool call carries an OAuth access token, not a Better Auth session, so calling them from a tool fails. Learners will get a confusing 401 from inside their own server.
- **Evidence:** better-auth 1.7.28, `dist/plugins/organization/routes/crud-invites.mjs` (`use: [orgMiddleware, orgSessionMiddleware]`).
- **Proposed fix:** say that the tools write the invitation and remove the member through Better Auth's adapter (`(await auth.$context).adapter`), with the company from the tenant context, and that the invitee accepts on a page that uses the plugin's own `acceptInvitation` (which needs their signed-in session and checks the email).

## 4. Company picker loops when a user has two companies (Better Auth oauth-provider + organization)

- **Status:** open (fixed in this fork's step 07)
- **Where:** any step whose picker page calls `authClient.organization.setActive` and then `authClient.oauth2.continue({ postLogin: true })` (steps 4 onward follow this shape)
- **Problem:** on the picker page the `oauthProviderClient` plugin adds the signed OAuth query to every POST. `set-active` refreshes the session cookie, so `@better-auth/oauth-provider`'s after-hook re-runs authorize without `isContinuation`; `postLogin.shouldRedirect` says "show the picker", and the response is `{ redirect: true, url: "/select-company?..." }`. The client's built-in redirect plugin navigates there, cancelling the `continue` call. With low latency `continue` wins; on a real deployment the user loops on the picker.
- **Evidence:** `wrangler tail`: set-active 200 (1.6 s), oauth2/continue outcome `canceled` after 21 ms, then the picker reloads. Reproduced by calling set-active with `oauth_query` and reading `{"redirect":true,"url":"/select-company?..."}`. better-auth 1.7.28.
- **Proposed fix:** tell learners to call set-active without the signed query (a plain `fetch` to `/api/auth/organization/set-active`), then `oauth2.continue({ postLogin: true })`, and to test the picker against the deployed server with a user in two companies.
