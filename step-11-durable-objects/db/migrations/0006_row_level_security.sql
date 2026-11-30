-- 0006: row-level security on every table that holds a company's rows
-- (book lessons 19.8 and 19.9).
--
-- From here on, Postgres itself filters every query to one company, the one
-- named by the setting app.tenant_id. src/db.ts sets it once per transaction,
-- from the verified token:
--     SELECT set_config('app.tenant_id', $1, true)   -- true: this transaction only
-- so even a tool query that forgot its WHERE org_id = $1 sees only the
-- caller's rows. The code's own filter stays too: two guards, each tested.
--
-- ENABLE turns the policies on. FORCE applies them to the table's owner as
-- well (without it, the owner skips them). Only a superuser or a role with
-- BYPASSRLS can still skip them, and the connector role is neither.
--
-- Failing closed: current_setting('app.tenant_id', true) is NULL (or '')
-- when no company is set, and org_id = NULL is never true, so a query with
-- no company sees no rows and can write none.
--
-- USING decides which rows a query can see (and update or delete).
-- WITH CHECK decides which rows it may write. They are written out both, even
-- though a FOR ALL policy with no WITH CHECK reuses USING for writes, so the
-- rule is plain to a reader and the role check in the tests can insist on it.
--
-- One policy per table, for every role (no TO clause): the connector AND the
-- owner are held to the same one-company rule. The only rows any role can
-- touch without naming a company are none.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'public.categories', 'public.products', 'public.customers', 'public.orders', 'public.order_items',
    'staging.flat_sales', 'staging.order_lines_1nf', 'staging.orders_2nf', 'staging.products_2nf', 'staging.order_items_2nf'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      $p$CREATE POLICY one_company ON %s FOR ALL
           USING (org_id = current_setting('app.tenant_id', true))
           WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$,
      t);
  END LOOP;
END
$$;
