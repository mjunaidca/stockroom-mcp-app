# Step 06 discussion: what I asked and what I learned

My questions while building this step, with the answers, in the order I asked them.

## 1. The plan, and the choices left to me (2026-11-28)

Claude planned the step and built it while I was on chat only. The plan was Hyperdrive in front of Neon's direct address with caching off, a connector role made in SQL, `forTenant` as the only place that sets the company, three new tools, row-level security on every company table, and a data matrix. Four choices were put to me. Each one below shows Claude's pick, which the code follows until I answer:

- **A. Roles:** one Worker role, `stockroom_app`, with SELECT and INSERT on orders and order_items only (the README's way). The other option was the book's separate reader and writer roles, which needs two Hyperdrive configs. *(Claude's pick: one role.)*
- **B. Policy scope:** one policy per table for every role, so the owner is held to it too once RLS is forced. The other option was `TO stockroom_app` only, leaving the owner to rely on `BYPASSRLS`, which Neon doesn't document for `neondb_owner`. *(Claude's pick: every role.)*
- **C. create_order retries:** return an identical order made in the last 10 minutes (`allow_duplicate` to override), or accept an idempotency key, or have no guard. *(Claude's pick: the 10-minute guard.)*
- **D. Local dev:** the local Postgres for `npm run dev` and tests, with Neon only for deployed branches, or `npm run dev` on a Neon dev branch. *(Claude's pick: local Postgres. A Neon `dev` branch can still be set through `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` in `.env`.)*

## 2. Choices made while building

- **The owner's address left the Worker.** Step 05 put `DATABASE_URL` (the owner) in `.dev.vars`, so the Worker could change the schema. Now the db scripts read `OWNER_DATABASE_URL` from `.env` or `.env.neon`, and the Worker has only `HYPERDRIVE`, as `stockroom_app`. The prompt 1 instruction to set the connection string "as a secret" no longer applies.
- **Hyperdrive caching is off**, and every tool still filters `org_id = $1` itself. A cache keys on the SQL and its parameters. The company is set by `set_config` earlier in the transaction, so the cache can't see it.
- **The timeout moved into `set_config('statement_timeout', $2, true)`**, in the same statement that names the company (book 19.17). The connect timeout is 8 s, because a sleeping Neon branch has to wake up.
- **Keyset paging, not OFFSET:** the cursor is the last order's date and id plus a 6-byte fingerprint of the filters. A cursor from another search is refused. There is no company in it, and none is needed.
- **create_order** is serialized per company with `pg_advisory_xact_lock`. Hyperdrive supports transaction-level advisory locks but not session-level ones. Order numbers continue from the company's highest. It records `created_by` from the token. It can't create customers or products.
- **The query check** records every SQL statement the tools run during the matrix, by spying on the `pg` driver. Each one that touches a company table must pass the caller's company as `$1`, and each read must contain `org_id = $1`.
- **Concurrency test: 20 pairs, not 100.** Locally there's no pool and Postgres allows 100 connections. 50 pairs hit "could not be reached", the same failure book 19.17 describes.
