# Stockroom Inventory: how companies are kept apart

A **tenant** is one customer company: a distributor or retailer that uses Stockroom Inventory. One deployment of this MCP server serves all of them, from one set of tables. This file explains how a request becomes "this company", how the database keeps every company to its own rows, and which tests prove it. A cross-tenant leak fails the step outright, so every rule here has a test.

## 1. One tier: shared tables with row-level security

Every company lives in the same Neon database, in the same tables. Every company row carries `org_id`, and **row-level security** (RLS: a Postgres feature that filters rows by a policy on every query, whatever the SQL says) shows each transaction only the rows of the company it is for.

The dedicated tier the sales assistant had (a separate Neon project per enterprise company) is **out of scope for v1** (SPEC.md section 10). The router that would pick a database still exists and **fails closed**: `connectionStringFor` in `src/platform/db.ts` returns the shared database for the `shared` tier and throws `TenantRoutingError` for anything else, so a company registered on another tier is refused, never quietly sent to the shared database.

## 2. How a request becomes a tenant

1. **The token says which company.** When a person connects Claude or ChatGPT, they pick a company (`src/platform/auth/company-choice.ts`), and Better Auth puts it in the access token as the `org_id` claim (`ORG_CLAIM` in `src/platform/auth/options.ts`). A token speaks for one company for its whole life. There is no switch-company tool, and no tool, resource or widget ever takes a company or user ID as input.
2. **The token is verified** by `requireMcpAuth` in `src/index.ts`: signature, issuer, expiry, and audience = this server's `/mcp`.
3. **Membership, role and tier are read fresh from D1 on every request** (`resolveTenant` and `currentTenant` in `src/platform/tenant.ts`): one query joins `member` with the `tenant` registry. A removed member or a demoted admin is refused on their next call, not when their token expires.
4. **The registry fails closed.** A company with no `tenant` row is refused with 403 (`no_tenant_record`), never treated as shared. Companies are added to the registry on the shared tier when they are created (`registerTenant`).
5. **The result is a `TenantContext`**: `orgId`, `userId`, `role` (`owner`, `admin` or `member`), `tier` and `requestId`. `createServer` in `src/index.ts` builds a fresh `McpServer` for each request, and every tool closes over this context.

Two guards decide what a call may do, checked independently: the OAuth **scope** the client was granted (`src/platform/scopes.ts`) and the person's **role** in this company. A member whose client holds `stockroom:admin` is still refused an admin tool.

## 3. The database side

### The one door: `forTenant`

Every query reaches Postgres through `forTenant(tenant, "read" | "write", work)` in `src/platform/db.ts`. It:

- opens a connection through Hyperdrive (`env.HYPERDRIVE`), logged in as the connector role `stockroom_app`;
- starts a transaction (`BEGIN READ ONLY` for reads, so Postgres refuses any write in it);
- names the company for **this transaction only** with `SELECT set_config('app.tenant_id', $1, true)`, a bound parameter, never pasted text. Hyperdrive pools connections in transaction mode, so a setting that outlived the transaction could leak to the next company's request;
- commits, or rolls everything back if anything throws.

The one exception is `forStripeLookup`: a Stripe webhook knows only a Checkout session or customer ID, so it opens a read-only transaction that sets `app.stripe_session` or `app.stripe_customer` instead, and two narrow policies in `db/migrations/0002_platform.sql` let it read exactly that one billing row.

### The policy: `enable_company_rls`

`db/migrations/0001_roles_rls.sql` defines one helper that every company table calls right after `CREATE TABLE`, so the rule is written once:

- `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY` (FORCE applies it to the table's owner too);
- one policy, `one_company`, `FOR ALL`, with both `USING (org_id = current_setting('app.tenant_id', true))` (which rows a query sees, updates or deletes) and the same `WITH CHECK` (which rows it may write);
- `REVOKE TRUNCATE`, because TRUNCATE empties a table without looking at rows.

It fails closed: with no company set, `current_setting(..., true)` is NULL, `org_id = NULL` is never true, and the query sees and writes nothing.

### The connector role

`stockroom_app` is created in SQL with `NOBYPASSRLS`, `NOSUPERUSER`, `NOCREATEDB` and `NOCREATEROLE`, and gets table-by-table grants for only what the tools need. It has no `UPDATE` or `DELETE` on `stock_movements` or `audit_log`, may only update `count_needed` on `stock_levels`, and cannot change the schema. Migrations run as the owner, from the laptop (`db/migrate.ts`); the Worker never sees the owner's address.

**Hyperdrive caching is off** for every config: a cached answer is keyed on the SQL text and parameters, and the company is set earlier in the transaction, so a cache could hand one company another's result.

### Keys that start with the company

Every primary key, unique key and foreign key starts with `org_id` (`db/migrations/0003_inventory.sql`): `products (org_id, product_id)`, `UNIQUE (org_id, sku)`, `purchase_orders (org_id, po_id)`, and so on. A foreign key from one of B's rows can therefore only point at another of B's rows. Composite keys also carry business rules: a PO line's key `(org_id, po_id, supplier_id)` makes its supplier the PO's supplier, and `(org_id, supplier_id, product_id)` means you can only order an item that supplier sells you.

### Per-company PO numbers

PO numbers count per company (`PO-1`, `PO-2`, ...), handed out by the `next_po_number` trigger from the owner-only `po_counters` table. A shared sequence would tell one company how many orders the others place, and would make a guessed number meaningful. `PO-1` exists in every company, and each one sees only its own.

## 4. The platform and the product

The code is a modular monolith (SPEC.md section 8):

- `src/platform/` is everything any product needs: auth, the tenant context, `forTenant`, scopes, confirmations, the audit log, the write limit, telemetry, plans and billing. **It never imports product code.**
- `src/inventory/` is Stockroom Inventory: its tools, rules, queries, widgets and the import consumer.
- `src/index.ts` is the composition root, the only file that imports both. It passes the product's `ADMIN_TOOLS` list to the platform's scope and audit guards.

`test/boundary.test.ts` enforces it: "no file under src/platform/ imports from outside src/platform/", and "the checker itself catches a platform file that imports product code". So every tenancy rule lives once, in the platform, and a product tool can't step around it.

## 5. Names that carry the company

Anything named outside the database starts with the company, built only by the helpers in `src/platform/tenant.ts` from the verified context, each part URI-encoded so a part containing `:` can't fake a deeper key:

- `tenantKey(ctx, ...)` gives `org:<orgId>:...`;
- `tenantObjectName(ctx)` gives `org:<orgId>:user:<userId>`. In v1 it is used as the key of the per-person write limit (`writeLimitKey`, `src/platform/rate-limit.ts`); there are no Durable Objects;
- `logEvent` puts `orgId`, `userId` and `requestId` on every log line.

## 6. Background work: the import queue

CSV imports run on Cloudflare Queues (SPEC.md 7.1). `startImport` (`src/inventory/imports/start.ts`) puts the **tenant envelope** (`orgId`, `userId`, `requestId`, from `toEnvelope`) in every message. Nothing in the envelope is trusted later:

- before each batch, the consumer (`consumeImportBatch`, `src/inventory/imports/consumer.ts`) re-reads the importer's membership and role in D1 with `currentTenant`. Removed, or no longer an admin? The batch's rows are recorded as refused with the reason, and nothing else is written;
- the batch is written in one `forTenant` transaction for that company, so row-level security applies to the consumer exactly as to a tool;
- the plan is re-checked with the billing row locked before a price-list batch creates products;
- the dead-letter consumer only needs to know where the company lives (`tenantRoute`), so it can mark rows failed even if the importer is gone.

There are no Workflows, Tasks, Events or scheduled jobs in v1 (SPEC.md section 10).

## 7. The proof

| What | Test |
|---|---|
| Every table with an `org_id` has forced RLS and exactly the one-company policy; the connector's grants, column grants and roles are pinned; with no company set every table is empty | `test/inventory/data-matrix.test.ts` |
| B can't read A's rows even by A's exact IDs, can't write rows naming A, can't update or delete A's rows, and its keys can't point at A's | `test/inventory/cross-tenant.test.ts` |
| Every tool, called from both sides; the other company's SKU and supplier are "not found" in the same words as ones nobody has; B's printable PO is a 404 for A's people; a token with a wrong, missing or non-string company claim is refused | `test/tenancy/cross-tenant.test.ts` |
| The company comes only from the token; removal and demotion take effect on the next call; the registry fails closed | `test/tenancy/context.test.ts` |
| Tenant-scoped names, the envelope's shape, the router refuses any tier but shared | `test/tenancy/helpers.test.ts` |
| Settings, invitations and removals stay inside one company | `test/tenancy/company.test.ts` |
| An import stops when its importer is removed or demoted | `test/inventory/imports.test.ts` |
| The platform never imports the product | `test/boundary.test.ts` |
