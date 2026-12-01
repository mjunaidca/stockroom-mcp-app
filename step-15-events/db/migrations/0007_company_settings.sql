-- 0007: each company's own settings (Step 07, book lesson 19.11).
--
-- Per-company rules live in DATA, not in per-company code: one row per
-- company, read by the tools that need it. It is business data, so it lives
-- in the sales database the company lives in (shared or dedicated), under the
-- same forced row-level security as every other company table, and it is
-- cached in Workers KV under org:<orgId>:settings.
--
-- A company with no row uses the defaults below; get_company_settings says so
-- out loud (isDefault) instead of pretending they were chosen.
CREATE TABLE company_settings (
  org_id text PRIMARY KEY,
  -- ISO 4217 code, such as PKR or USD. A label for now: the demo data is in PKR.
  currency char(3) NOT NULL DEFAULT 'PKR' CHECK (currency ~ '^[A-Z]{3}$'),
  -- The month the company's financial year starts: 7 (July) for Pakistan.
  fiscal_year_start_month smallint NOT NULL DEFAULT 7 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  -- Orders whose total reaches this amount are flagged as large by
  -- create_order. NULL means no threshold.
  large_order_threshold numeric(14, 2) CHECK (large_order_threshold > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Who last changed them (a user ID from the auth database).
  updated_by text NOT NULL
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON company_settings FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The connector reads settings and upserts them (INSERT ... ON CONFLICT DO
-- UPDATE needs all three). Still no DELETE and no TRUNCATE.
GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_app;
REVOKE TRUNCATE ON company_settings FROM PUBLIC;
