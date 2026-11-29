# Step 07 discussion

Questions, answers and decisions for this step, in order.

## Decisions (2026-11-29, Muhammad: "your picks")

- **A. Step 07's Neon database:** a real Neon branch `step-07`, made from the branch that holds `s6`. Why: the bootcamp's one-branch-per-step rule; a branch is a copy-on-write clone, so it starts with Step 06's schema, data and connector role, and a migration here can't break Step 06 while it is graded.
- **B. The enterprise company's database:** a separate Neon project. Why: a true silo (own compute, backups, region), the database-per-tenant model in Neon's multitenancy guide. A second database on the same branch would share compute, so a noisy neighbour would still slow it.
- **C. Tenant registry (tier, Hyperdrive binding):** D1, beside the companies. Why: the router must know a company's tier before it knows which Postgres to open, so the registry can't live inside one of those Postgres databases.
- **D. Invites:** `invite_member` creates a Better Auth invitation and returns an accept link the admin shares; no email service yet (Better Auth's `sendInvitationEmail` is optional). Email verification and password resets stay deferred.
- **E. Test folder:** `test/tenancy/`, matching every earlier step (bootcamp feedback #2).
- Better Auth stays on 1.7.28 (1.7.29 is a day old).

## Q1. "Explain TENANCY.md to me" (2026-11-29)

**Analogy used:** an office building. Pool = one big open-plan floor where every desk drawer has a lock (`org_id` plus RLS). Bridge = each company gets its own floor in the same building (schema per company); the wrong lift button (`search_path`) puts you on someone else's floor. Silo = each company gets its own building (Neon project).

**Answer in short:**
- Default tier is the pool (Step 06's shared tables with forced RLS). The enterprise tier is a silo: its own Neon project behind its own Hyperdrive binding. No bridge tier: it costs as much to migrate as a silo but isolates no better than a pool.
- The dedicated database runs the same migrations, RLS included, so a router bug (sending company A's request to company B's database) still returns nothing: the policy filters by `app.tenant_id`, which is A, while every row there is B's.
- The registry (`tenant` table: `org_id`, `tier`, `hyperdrive_binding`) lives in D1 because the router needs it before it can choose a Postgres. A company with no row is refused (fail closed); defaulting to `shared` would silently put an enterprise company's reads and writes in the shared database.
- One tenant context per request, `{ orgId, userId, role, tier, requestId }`: the company from the token only, the role and tier re-read from D1 every call. Every touchpoint (Postgres via `forTenant(ctx)`, KV via `tenantKey(ctx)`, logs via `logEvent(ctx)`, later DOs and queue envelopes) takes that context, never an ID from tool input.
- Nuance: `db:migrate:all` stopping at the first failure is not atomic across databases. The databases before the failure are already on the new version; stopping means the mismatch is visible and recorded, not that it can't happen.

**Self-check asked:** if `forTenant` picked the database from a `tier` argument the model passed in, instead of from `ctx.tier`, what could go wrong, and which guard would still save you?

**Muhammad's answer:** "the model could pick dedicated and read another company's database."

**Correction:** half right. The model could route the call to a database it shouldn't touch, but it would *connect* there, not *read* anything: that database runs the same RLS, `app.tenant_id` is still the caller's `orgId` from the token, and every row there carries the other company's `org_id`, so the query returns zero rows. That is the section 2 guard (RLS in the dedicated database too). The worse case is the other direction: the model passes `shared` for an enterprise company, so its reads come back empty and `create_order` writes its orders into the shared database. RLS doesn't stop that, because those rows carry the right `org_id`; they are just in the wrong building, which breaks the enterprise contract. Rule: anything that decides isolation (company, user, role, tier, which database) comes from the token and the D1 registry, never from tool input.

## Prompt 5 decisions (made by Claude, open to challenge)

- **Settings with no row** return the defaults (PKR, July, no threshold) with `isDefault: true`, instead of failing. Lesson 19.11 calls a missing row a load error; for display settings with safe defaults, saying "these are defaults" out loud is the honest middle.
- **The sales threshold does something:** `create_order` flags `large_order` when the total reaches it. That makes "per-company rules in data, not code" concrete.
- **Invitations are written through Better Auth's adapter**, not its `createInvitation` API, because that API needs a browser session and an MCP call only has an OAuth token. Acceptance does use Better Auth's own endpoint (it checks email, status and expiry).
- **Known gap until email exists:** with no email verification, anyone holding the link could sign up with the invited address and accept. The link is random and lives 48 hours; email verification closes the gap later.
- **Annotations:** `update_company_settings` and `remove_member` are destructive (they overwrite or remove); `invite_member` only adds. Elicitation confirmations come in Step 16.
