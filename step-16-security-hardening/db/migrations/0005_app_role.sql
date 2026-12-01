-- 0005: the connector role the Worker uses, with least privilege.
--
-- Two roles from now on:
--   - the OWNER (whoever runs this file: neondb_owner on Neon, you locally)
--     owns the tables and runs migrations. It never serves a tool call.
--   - stockroom_app, the CONNECTOR, is the only role the Worker (through
--     Hyperdrive) logs in as. It can read the sales tables and add orders,
--     and nothing else: no schema changes, no UPDATE, DELETE or TRUNCATE.
--
-- Why it is made here, in SQL, and not in the Neon console: roles made in
-- the console (or API) join neon_superuser, which can carry BYPASSRLS, and a
-- role that bypasses row-level security makes 0006 pointless. Roles made
-- with SQL join nothing (Neon docs, "Manage roles").
--
-- NOLOGIN here on purpose: a password must never be in a file git tracks.
-- db/app-role.ts gives it LOGIN and a random password on a Neon branch; the
-- tests give it LOGIN with no password (the local Postgres trusts localhost).
--
-- A role belongs to the whole Postgres server, not one database, so a second
-- database on the same server (or a Neon branch copied from this one) may
-- already have it. Hence the IF NOT EXISTS.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

-- Who placed an order, and when it was recorded. Old orders (from the
-- spreadsheet) have no creator, so created_by may be null. created_by is the
-- Better Auth user id from the verified token, never from tool input.
ALTER TABLE orders
  ADD COLUMN created_by text,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();

-- Start from nothing, then grant only what the tools need.
REVOKE ALL ON ALL TABLES IN SCHEMA public, staging FROM stockroom_app;
REVOKE ALL ON SCHEMA public, staging FROM stockroom_app;

GRANT USAGE ON SCHEMA public, staging TO stockroom_app;
-- Reads: the five tables, and the raw spreadsheet for compare_designs.
GRANT SELECT ON categories, products, customers, orders, order_items TO stockroom_app;
GRANT SELECT ON staging.flat_sales TO stockroom_app;
-- Writes: create_order adds an order and its lines. That's all.
-- (An identity column needs no extra grant for its sequence.)
GRANT INSERT ON orders, order_items TO stockroom_app;
-- Not granted, on purpose: schema_migrations, the 1NF and 2NF working
-- tables, UPDATE, DELETE, TRUNCATE, REFERENCES and TRIGGER on anything.

-- TRUNCATE skips row-level security entirely (it empties the table without
-- looking at rows), so not even the owner keeps it on the sales tables. A
-- migration that really needs it can grant it back, in review.
REVOKE TRUNCATE ON categories, products, customers, orders, order_items FROM CURRENT_USER;
REVOKE TRUNCATE ON staging.flat_sales, staging.order_lines_1nf, staging.orders_2nf, staging.products_2nf, staging.order_items_2nf FROM CURRENT_USER;
