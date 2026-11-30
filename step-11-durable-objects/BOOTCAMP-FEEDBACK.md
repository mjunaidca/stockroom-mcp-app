# Step 11 bootcamp feedback

Issue-ready findings for panaversity/learn-mcp.

## 1. Prompt 1 points the connection string at `.dev.vars` and asks for a new Neon branch

- **Where:** step-11 README, instruction 1.
- **Problem:** since step 06 the server reaches Neon through Hyperdrive, so there is no connection string in `.dev.vars` or in a Worker secret to repoint; the only places are the Hyperdrive config and the owner URL the migration scripts use. And with additive migrations (step 11 adds none to Neon at all: drafts and counters live in the Durable Object), reusing the previous branch is safe and avoids a new Hyperdrive config and password. Same as feedback #1 in steps 08 to 10.
- **Proposed fix:** "If this step adds a Neon migration, create a branch `step-11` from your step-10 branch and a Hyperdrive config for it; this step's state lives in the Durable Object, so you may keep using step 10's branch."

## 2. The rate-limiting binding is not an "exact" alternative

- **Where:** step-11 README, "Alternatives" and the Official docs list.
- **Evidence:** https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/ (checked 2026-11-30): counts are per Cloudflare location and eventually consistent, so a burst can pass the limit, and periods are only 10 or 60 seconds.
- **Proposed fix:** say so in the bullet: "approximate and per location, fine for abuse protection, not for a billing quota or an exact per-user limit".
