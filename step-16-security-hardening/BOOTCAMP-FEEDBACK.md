# Step 16 bootcamp feedback

Issue-ready findings for panaversity/learn-mcp.

## 1. Prompt 1 assumes a new Worker and Neon branch per step

- **Status:** worked around in this fork.
- **Where:** `step-16-security-hardening/README.md`, Build it, prompt 1.
- **Problem:** it renames the Worker to `learn-mcp-step-16` and creates a `step-16` Neon branch. A learner who keeps one stable Worker from step 13 (so clients connect once, and the free plan's 10 D1 databases last) must skip both.
- **Proposed fix:** say "if you deploy each step as its own Worker" in the prompt, or offer the stable-Worker path from step 13 on.

## 2. The "injected instruction in an order note" test has no surface in the reference design

- **Status:** worked around in this fork (added a delivery note to orders, migration 0015).
- **Where:** README, "What you will build" and prompt 5.
- **Problem:** nothing in steps 05 to 15 gives orders a free-text field, so the test can't be written as stated. The real outsider-controlled text in the app is a user's display name, which any sign-up can choose and an admin's model reads in the member list.
- **Proposed fix:** name the display name as the injection surface, or have step 05 or 06 add a delivery note column.

## 3. Prompt 4 can point at the SDK's own helpers

- **Status:** used in this fork.
- **Where:** prompt 4 (sealing `requestState`) and prompt 3 (scopes per tool).
- **Problem:** `@modelcontextprotocol/server` 2.4.0 ships `createRequestStateCodec` (HMAC, binding, expiry, constant-time check, plugged into `ServerOptions.requestState.verify` so bad state is refused before any tool runs), `inputRequired`/`inputResponse`, and per-tool `scopeChallenge: requireScopes(...)`. Learners who hand-roll HMAC tend to miss the binding or the timing-safe compare.
- **Proposed fix:** mention these helpers in prompts 3 and 4.

## 4. The client matrix's "ChatGPT: webhook" for Events didn't hold live

- **Status:** measured 2026-12-01.
- **Where:** step 15 and step 16 notes on client support.
- **Problem:** connected as a custom MCP server, ChatGPT never called `events/subscribe` (0 subscriptions in the database; the Worker log shows only tools and resource reads), and it answered "what's new?" with `list_orders`, not the events tool.
- **Proposed fix:** say that the fallback tool is the path every client uses today, and ask learners to check the log rather than the matrix.

## 5. "Cloudflare blocks private addresses from Workers" isn't documented

- **Status:** open question.
- **Where:** step 15 webhooks (SSRF).
- **Problem:** Cloudflare's fetch, limits and compatibility-flags pages don't say a Worker's fetch refuses private or internal addresses, so DNS rebinding against a webhook URL can't be ruled out from the docs.
- **Proposed fix:** a sentence in step 15 or 16 on what the platform does and doesn't guarantee, and the name, certificate and no-redirect checks a learner should rely on instead.
