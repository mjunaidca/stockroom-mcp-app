-- 0001: Stockroom Inventory's fresh start: the connector role, and the one
-- helper every company table uses to turn on row-level security.
--
-- Step 21 starts a NEW product on a new database, so its migration history
-- starts at 0001 instead of replaying the sales lessons (0001 to 0017 in
-- db/migrations/). What those lessons taught is kept, merged into 0001 to 0003:
--   - two roles: the OWNER (whoever runs migrations) owns the tables; the
--     CONNECTOR, stockroom_app, is the only role the Worker logs in as;
--   - forced row-level security on every table that holds a company's rows,
--     with the company named per transaction by src/platform/db.ts:
--         SELECT set_config('app.tenant_id', $1, true)   -- this transaction only
--   - grants that give the connector only what the tools need.
--
-- The connector role. Made in SQL (not the Neon console) so it joins nothing
-- that could carry BYPASSRLS. NOLOGIN here on purpose: a password never goes
-- in a file git tracks; db/app-role.ts gives it LOGIN and a random password,
-- and the tests give it LOGIN with no password (local Postgres trusts
-- localhost). A role belongs to the whole Postgres server, so it may exist.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
END
$$;

-- Start from nothing; each later migration grants table by table.
REVOKE ALL ON SCHEMA public FROM stockroom_app;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO stockroom_app;

-- The helper. Every company table calls it right after CREATE TABLE, so the
-- rule is written once and can't be typed slightly differently on one table:
--   ENABLE  turns the policy on;
--   FORCE   applies it to the table's owner too (only a superuser or a
--           BYPASSRLS role can still skip it, and the connector is neither);
--   USING   which rows a query can see, update or delete;
--   WITH CHECK  which rows it may write.
-- Failing closed: with no company set, current_setting(..., true) is NULL,
-- org_id = NULL is never true, so the query sees and writes nothing.
-- It also takes TRUNCATE away from everyone: TRUNCATE empties a table
-- without looking at rows, so it would skip the policy.
-- The data-matrix test (test/inventory/data-matrix.test.ts) pins the result
-- on every table, so a table that skips this helper fails the build.
CREATE FUNCTION public.enable_company_rls(t regclass) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
  EXECUTE format(
    $p$CREATE POLICY one_company ON %s FOR ALL
         USING (org_id = current_setting('app.tenant_id', true))
         WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$,
    t);
  EXECUTE format('REVOKE TRUNCATE ON %s FROM PUBLIC', t);
END
$$;
-- Only migrations (the owner) call it.
REVOKE EXECUTE ON FUNCTION public.enable_company_rls(regclass) FROM PUBLIC;
