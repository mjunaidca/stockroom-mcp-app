# Step 07: before and after, and how it compares to professional work

Written 2026-11-29, after the deploy of `learn-mcp-step-07`.

## Before (Step 06) and after (Step 07)

| Area | Step 06 | Step 07 | Why it's better |
| --- | --- | --- | --- |
| Who the request is for | `resolveCaller`: user, company, role | `resolveTenant`: company, user, role, **tier**, request id, in one D1 query per request | One context object that every tool, log line and (later) background job uses, so no feature can invent its own idea of "the company" |
| Where data lives | One shared database for every company | Shared tier (shared tables + forced RLS) **or** a dedicated Neon project per enterprise company, chosen by a D1 registry row | Stockroom can sign the big retailer that demands its own database without forking the code |
| Routing | `forTenant(orgId)` always opened the one database | `forTenant(tenant)` is also the tenant router; a missing or wrong binding fails closed | The tools didn't change at all; a routing bug can't send an enterprise company's writes to the shared database |
| Defence in depth | RLS on the shared database | RLS on **every** database, including the dedicated one | Two walls: the wrong connection AND a missing filter are both needed to leak |
| Migrations | One database | `npm run db:migrate` runs over every tenant database and stops at the first failure | No silent schema drift between tenants |
| Unknown company | Treated as any member check | A company missing from the registry is refused (403), never treated as shared | A lost registry row can't quietly downgrade an enterprise tenant |
| Per-company rules | None | `company_settings` under RLS + KV cache at `org:<id>:settings`; `create_order` flags large orders by each company's own threshold | Per-company behaviour as data, not `if (company === ...)` code |
| A company's life | Members added by hand in SQL | `invite_member` (link + accept page), `remove_member` (never the last admin), `list_my_companies` | An admin can run their own team; removal bites on the next call |
| Names that carry the company | None needed yet | `tenantKey`, `tenantObjectName`, `TenantEnvelope`, `logEvent` | Steps 11 to 15 (Durable Objects, queues, workflows, tasks, events) are tenant-scoped from their first line |
| Proof | 61 tests, one-database data matrix | 106 tests; 45 in `test/tenancy/`, both tiers, both directions, including SQL with its `WHERE` stripped | The suite tries to break isolation, so a pass means something |

## Compared with professional multi-tenant SaaS

What matches current practice:

- **Pool by default, silo for paying or regulated customers.** This is the AWS SaaS Lens pool/silo model that most B2B SaaS uses, and it agrees with book lesson 19.7. Schema-per-tenant (bridge) is the least used option today, and Neon's guide advises against it.
- **Postgres row-level security with a per-transaction tenant setting.** This is how Supabase, Nile and many in-house SaaS platforms isolate pooled tenants. `set_config(..., true)` inside a transaction is the pooling-safe form.
- **A control plane separate from the data plane.** The D1 tenant registry plays the part of the "catalog" in Neon's multitenancy guide, and of the tenant service in AWS's reference designs.
- **The tenant from the verified token, re-checked every request.** This is how WorkOS, Clerk, Auth0 Organizations and Better Auth organizations recommend B2B auth.
- **Cross-tenant tests that attack.** Mature teams run these in CI. Few small teams do.

Where professional systems go further (honest gaps, most planned in later steps):

| Gap | What pros do | Where it lands |
| --- | --- | --- |
| No email | Email verification, password reset, invitation emails (Resend, Postmark, SES) | Deferred; closes the invite-link gap noted in DISCUSSION.md |
| No enterprise SSO | Per-company OIDC or SAML, often through WorkOS or Better Auth's SSO plugin, plus SCIM provisioning | Prompt 6, skipped for now |
| Destructive tools without confirmation | A confirmation step (MCP elicitation) before `remove_member` or changing settings | Step 16 |
| No per-company rate limits | Per-tenant quotas so one company can't slow the others (noisy neighbour) | Step 11 (Durable Objects) and Step 20 |
| No audit log | Who did what, per company, kept apart from debug logs | Step 16 |
| Onboarding an enterprise tenant needs a deploy | A provisioning API that creates the Neon project, roles and pool through APIs, plus a catalog with each tenant's schema version | Fine for a handful of enterprise customers; would need a redesign for self-service silos |
| No company export or close-down flow | Per-tenant export, deletion proved by a count of zero rows, and an offboarding runbook (lesson 19.11) | Not yet scheduled; a good capstone extra |
| Migrations run from a laptop | Migrations run in CI or CD against every tenant database, with a canary tenant first | Step 17 and Step 18 |
| Shared-tier backups are all or nothing | Per-tenant point-in-time restore (silo) or row-level export tooling (pool) | The silo tier already has it through its own Neon project |
