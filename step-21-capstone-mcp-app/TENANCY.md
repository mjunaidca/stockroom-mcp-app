> **To be rewritten for Stockroom Inventory in Prompt I.** This file still describes the step 20 sales assistant (copied with the code in step 21). Its names, resources and threats are out of date: the sales tools, Durable Objects, Workflows, queues, Events, Skills and the dedicated tier were removed in Prompt E. Read SPEC.md and the code, not this file, until it is rewritten.

# TENANCY.md: how Stockroom keeps companies apart

A decision record for Step 07. A **tenant** is one customer company: a distributor or retailer that buys Stockroom. One deployment of this MCP server serves all of them.

## 1. The three isolation models

| | Shared tables + RLS (pool) | Schema per company (bridge) | Database or Neon project per company (silo) |
| --- | --- | --- | --- |
| **How** | One set of tables; every row carries `org_id`; row-level security filters by the company set for the transaction | Same database, one Postgres schema (`acme.orders`, `beta.orders`) per company | Each company gets its own database; on Neon, its own project with its own compute |
| **Isolation** | Logical. Two guards: `WHERE org_id = $1` in every query and a forced RLS policy that still filters if the `WHERE` is forgotten. One bug in the policy or a role with `BYPASSRLS` crosses every company | Logical, by `search_path`. A wrong `search_path` on a pooled connection reads another company's tables | Physical. A query can only see the database it is connected to; a cross-company read needs the wrong connection, not a wrong row filter |
| **Cost** | A few rows per company. Cheapest by far | A full set of tables per company; the catalog grows with every company | One compute per company. On Neon an idle project scales to zero and is close to free, but each one still counts against the plan (Launch 100 projects, Scale 1,000) |
| **Migrations** | Once | Once per company, inside one database | Once per company database; needs a runner that loops over every tenant and records which version each is on |
| **Noisy neighbours** | One company's heavy query slows everyone on the same compute | Same as pool: one compute | None between companies: each project scales on its own |
| **Backups and restore** | One backup for all; restoring one company means extracting its rows | Restore per schema is awkward; Neon warns it limits per-customer point-in-time restore | Per company point-in-time restore, without touching anyone else |
| **Compliance and residency** | Every company shares one region and one set of keys | Same as pool | Each project can sit in the region a contract requires, with its own credentials and deletion story |

What the sources say:

- **Book lesson 19.7:** start every company in shared tables, and move one out only for a reason you can write down (a contract, its size, its own backup schedule).
- **Neon's multitenancy guide:** recommends a project per tenant where possible, does not recommend schema per tenant for SaaS, and keeps a separate control-plane catalog of which tenant lives where. This is vendor guidance, and Neon sells projects, so we weigh it against the book.
- **Industry practice (AWS SaaS Lens pool/bridge/silo, used by most B2B SaaS):** pool by default, silo as a paid or compliance tier. Bridge is the least common today.

## 2. Decision

- **Shared tier (default): shared tables with forced row-level security**, as built in Step 06. Every small distributor Stockroom signs lands here.
- **Enterprise tier: a separate Neon project per company**, reached through its own Hyperdrive config. This is for the large retailer that insists on its own database: physical isolation, its own compute (no noisy neighbours), its own backups and region.
- **No schema-per-company tier.** It costs migration effort like a silo but isolates like a pool.
- **The dedicated database runs the same migrations, including RLS.** Its connector role and policy are the same as the shared database's, so a bug in the router alone is not enough to leak: a dedicated database still filters by `app.tenant_id`.

Choices Muhammad made for this step (see DISCUSSION.md): a Neon branch `step-07` for the shared database, a separate Neon project for the enterprise company, and the tenant registry in D1.

### Where "which tier is this company" lives

In **D1**, beside the companies and members (the auth control plane), in a `tenant` table: `org_id`, `tier` (`shared` or `dedicated`) and `hyperdrive_binding` (null for shared). The router has to know a company's tier *before* it knows which Postgres to open, so the registry can't live in one of those Postgres databases. Every new company gets a `shared` row when it is created. A company with no row is refused rather than treated as shared, so a missing row can't silently send an enterprise company to the shared database.

### Known costs of this design

- A Hyperdrive binding is static Worker configuration, so onboarding an enterprise company means `wrangler hyperdrive create`, a binding in `wrangler.jsonc`, a registry row and a deploy. That is acceptable for a handful of paid enterprise customers. Self-service silos would need a different design (for example, connection details in a secret store), which is out of scope.
- Migrations now run across several databases. `npm run db:migrate:all` loops over every tenant database and stops at the first failure, so no database is left half a version ahead without anyone noticing.

## 3. Where the server touches company data, and how each gets the tenant context

There is one **tenant context**, `{ orgId, userId, role, tier, requestId }`, resolved once per request in `/mcp` from the verified token plus a fresh D1 read of the membership and the registry. The company comes only from the token. The role and the membership come from the database on every request, so a removal or a demotion takes effect on the next call. Every handler gets this context, and none of them takes a company or user ID as input.

| Touchpoint | Today (Step 06) | Step 07 |
| --- | --- | --- |
| Token, then caller | `resolveCaller` reads role from D1 `member` | `resolveTenant` reads membership, role **and** tier in one D1 query; no row means 403 |
| Sales reads: `describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_sales_summary` | `forTenant(orgId, "read")` on the shared Hyperdrive | `forTenant(ctx, "read")`: the router picks the shared or dedicated Hyperdrive from `ctx.tier`; tool code unchanged apart from passing `ctx` |
| Sales write: `create_order` | `forTenant(orgId, "write")`, `created_by = userId` | Same, through the router |
| `list_company_members` (D1) | `WHERE organizationId = caller.orgId`, admin only | Same, with `ctx` |
| New `list_my_companies` (D1) | none | The user's memberships from D1; says to reconnect to switch |
| New `get_company_settings` / `update_company_settings` | none | A `company_settings` table in Postgres under RLS (in whichever database the company lives in), cached in KV at `tenantKey(ctx, "settings")` = `org:<orgId>:settings`; cache deleted on update |
| New `invite_member` / `remove_member` | none | Better Auth organization API, always for `ctx.orgId`; admin only |
| Resources and prompts | none (removed in Step 05 with the notes) | none yet. Any future resource URI or prompt reads through the same `ctx` |
| KV | none (the notes KV was removed in Step 05) | One `SETTINGS_CACHE` namespace; every key built only by `tenantKey(ctx, ...)` |
| Logs | `database_call_failed` logs `tool, orgId`; client-metadata logs carry no company | One `logEvent(ctx, event, fields)` helper adds `orgId`, `userId`, `requestId` to every tool log line; never rows, SQL, parameters or tokens |
| Later steps | none | `tenantObjectName(ctx)` for Durable Objects (Step 11); `TenantEnvelope { orgId, userId, requestId }` for queue messages, Workflow params, tasks and events (Steps 12 to 15), re-checked by the handler |

## 4. Test results

`npm test` runs everything (106 tests on 2026-11-29, all passing, against two local test databases: the shared one and Indus Retail's dedicated one). The tenancy suite is `test/tenancy/`, 45 tests in 5 files. The Step 06 data matrix (`test/data-matrix.test.ts`) still runs on the shared database, now with `company_settings` as its eleventh table.

The suite uses two companies on different tiers, each with a unique marker (customer name, email, order number): **Alpha** on the shared tier and **Indus** on the dedicated tier. A stray copy of Alpha's rows is also planted inside Indus's database, to stand for a bad restore or a routing bug.

| Attempt | File | Result |
| --- | --- | --- |
| Every tool (14 calls) as Alpha with Indus's customer, email and name as arguments, and the same the other way round | cross-tenant | Each sees its own marker, nothing of the other's |
| Create an order for the other company's customer | cross-tenant | "Not found", word for word the same as for a customer nobody has |
| Replay the other company's `list_orders` cursor | cross-tenant | Only my own orders |
| Read the other company's settings, and poison its KV entry | cross-tenant | Each reads only `org:<own id>:settings` |
| Guessed resource URIs (`note://<B id>`, an order URI, a KV key) and listing resources and prompts | cross-tenant | Empty lists; every read refused |
| A tool with every `org_id = $1` stripped from its SQL, on both databases | cross-tenant | Row-level security alone keeps each to its own rows (Indus never sees the stray Alpha copy) |
| A correctly signed token for a company the user doesn't belong to | cross-tenant, context | 403 |
| A token with no company, or a company that isn't a string | cross-tenant | 403 |
| Access after removal (Indus member removed with `remove_member`) | cross-tenant, company, context | 403 on the very next call |
| A demoted admin calling an admin tool | context | Permission denied (403); can still read sales |
| `org_id`, `orgId`, `company` slipped into tool arguments | context | Ignored: still only own data |
| Any tool input field naming a company, user, tenant or account | context | None exists |
| A company missing from the tenant registry | context | 403, never treated as shared |
| A dedicated company with no binding, a shared one with one, a connection string as binding | context | Refused by the D1 CHECK (a test found the NULL hole) |
| A dedicated company whose binding doesn't exist in the Worker | router | Tool error; nothing written to the shared database |
| Each company's rows and writes land only in its own database | router, company | Yes, for orders and settings |
| Member calling `update_company_settings`, `invite_member`, `remove_member` | company | Permission denied (403) |
| Accepting another person's invitation; removing the only admin; removing someone from another company | company | Refused |
| Tenant-scoped names (`tenantKey`, `tenantObjectName`, `TenantEnvelope`) | helpers | Company always first; a `:` in a part can't fake another prefix |

### Live test (2026-11-29, deployed version 4cd5cc76)

Two accounts, two companies: **Alpha Distributors** (shared tier, Neon branch `step-07`, us-east-2) and **Indus Retail** (dedicated tier, its own Neon project, us-east-1). Each was seeded with the demo sales plus one marker customer of its own.

| Check | Claude | ChatGPT | Screenshot |
| --- | --- | --- | --- |
| Which company am I connected to? | Alpha | Indus Retail (admin) | `chatgpt-indus-company.png` |
| Best customer this year | Alpha Wholesale Karachi (Alpha's marker) | Indus Flagship Store (Indus's marker) | `claude.png`, `chatgpt.png` |
| The other company's order (SO-6001 / SO-5001) | Not found | Not found | `claude.png`, `chatgpt.png` |
| Admin invites a second user | Link created | | `claude-invite.png` |
| The invited user picks a company at connect | | Picker lists both companies | `company-picker.png` |
| A member tries to change settings | | Refused: admin permission required | `chatgpt-member-refused.png` |

The live test found one real bug the automated suite could not: the company picker looped on the deployed server (a race between Better Auth's automatic redirect and the continue call, visible only at real latency). Fixed in `web/pages/SelectCompany.tsx`; see NOTES.md and bootcamp feedback #4. Both clients' models also noticed that each marker order is unusually large (one order worth PKR 29.4 million), which is how the marker was planted, not a data error.

## 5. Step 08: search by meaning under the same rules

- **Where vectors live:** in the company's own sales database (shared or Indus's dedicated one), in `policy_documents`, `policy_passages` and `products.description_embedding`. No separate vector store, so no second place that holds every company's text.
- **Same row, same key:** each passage carries `org_id` on the same row as its vector, and the company is part of its primary and foreign keys, so a passage can't point at another company's document.
- **Same guards:** forced row-level security (USING and WITH CHECK on `app.tenant_id`), searches only through `forTenant`, `WHERE org_id = $1` in every query, the company only from the token. The search tools take only text.
- **Vector index:** HNSW filters by company after walking the graph, so each search sets `hnsw.iterative_scan = strict_order` for its transaction.
- **Proof (cross-tenant suite):** the same discount question gives Alpha its 10% rule and Indus its 5% rule; a copy of Alpha's policies planted inside Indus's database never reaches Indus; with every `org_id = $1` stripped from the SQL, row-level security alone still keeps each company's search to its own passages. The data matrix found the two new tables on its own.

## Step 19: the dashboard

- `show_sales_dashboard` takes no company or user: its panels name data **sources** from a fixed list, and the server fills them inside one `forTenant` read transaction for the verified caller (row-level security on top; Indus's panels come from Indus's own database through the router).
- `my_draft` reads the caller's own Durable Object (`org:<orgId>:user:<userId>`), `my_import` the caller's own imports, `latest_report` follows `get_report_status`'s viewer rules.
- The drill-down (`get_dashboard_panel`, app-only) filters by an email or SKU the screen sends; the query still runs under the caller's company, so another company's email returns no rows. Tested in `test/dashboard.test.ts` (shared and dedicated tier, stranger company).

## Step 20: plans, usage and billing per company

| Touchpoint | How it stays per company |
| --- | --- |
| Plan (`billing_accounts`) | One row per company in the **shared** Neon database for every tier (control data, like the tenant registry), under the usual `one_company` policy |
| Checkout sessions (`billing_checkouts`) | Created only for a company the signed-in person is an admin of (checked in D1 on the call); stored before the browser goes to Stripe |
| Stripe webhook | Finds the company only from our stored session ID (plus the matching `client_reference_id`) or the Stripe customer we linked, through two SELECT-only policies keyed by `app.stripe_session` / `app.stripe_customer`; never from metadata; then writes as that company |
| Usage meter | `CompanyUsage` Durable Object named `org:<orgId>` from the verified token; one company's units never count against another's (`test/billing-attacks.test.ts`) |
| Background work | The import consumer and the report Workflow re-check the company's plan (within its allowance now?) before writing, next to the membership and role re-check |
