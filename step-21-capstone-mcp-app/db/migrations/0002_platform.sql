-- 0002: the platform tables every Stockroom product needs: per-company
-- settings, the audit log, billing, and the bookkeeping of CSV imports.
-- Merged from the sales lessons 0007, 0011, 0016 and 0017, reshaped for
-- Stockroom Inventory. Every table holds one company's rows under the forced
-- one-company policy (public.enable_company_rls, 0001).

-- ---------------------------------------------------------------- settings
-- Per-company rules live in DATA, not in per-company code: one row per
-- company, cached in KV under org:<orgId>:settings. A company with no row uses
-- these defaults, and get_company_settings says so (isDefault).
CREATE TABLE company_settings (
  org_id text PRIMARY KEY,
  -- ISO 4217 code. Both demo companies trade in US dollars.
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  -- The month the financial year starts (1 = January), for month-end reports.
  fiscal_year_start_month smallint NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  -- A purchase order whose total reaches this amount needs a manager's
  -- approval before it can be sent; below it, staff may send it themselves.
  approval_limit numeric(12, 2) NOT NULL DEFAULT 2500 CHECK (approval_limit >= 0),
  -- A stock adjustment is "large" (manager only, with a confirmation) when it
  -- crosses ANY of these: its value, its share of the stock on hand, or its
  -- number of units. Small corrections stay quick for staff.
  adjust_limit_value numeric(12, 2) NOT NULL DEFAULT 500 CHECK (adjust_limit_value >= 0),
  adjust_limit_pct smallint NOT NULL DEFAULT 20 CHECK (adjust_limit_pct BETWEEN 0 AND 100),
  adjust_limit_units integer NOT NULL DEFAULT 5 CHECK (adjust_limit_units >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Who last changed them (a user ID from the auth database).
  updated_by text NOT NULL CHECK (length(updated_by) <= 100)
);
SELECT public.enable_company_rls('company_settings');
-- The connector reads and upserts them (INSERT ... ON CONFLICT DO UPDATE
-- needs all three). No DELETE.
GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_app;

-- --------------------------------------------------------------- audit log
-- Who did what, when, with what result: one row per call to a tool that
-- changes something or is admin-only, and per refusal. Never argument VALUES
-- (personal data or secrets), tokens or tool output: only argument NAMES.
-- Append-only for the Worker: INSERT and SELECT, never UPDATE or DELETE.
CREATE TABLE audit_log (
  org_id      text        NOT NULL,
  id          bigint      GENERATED ALWAYS AS IDENTITY,
  at          timestamptz NOT NULL DEFAULT now(),
  -- The person (a user ID from the auth database), and the client app they
  -- used (the token's azp).
  user_id     text        NOT NULL CHECK (length(user_id) <= 100),
  client_id   text        CHECK (length(client_id) <= 300),
  tool        text        NOT NULL CHECK (tool ~ '^[a-z][a-z0-9_]{0,63}$'),
  outcome     text        NOT NULL CHECK (outcome IN ('ok', 'error', 'forbidden', 'rate_limited', 'confirmation_asked', 'confirmation_refused')),
  arg_names   text[]      NOT NULL DEFAULT '{}' CHECK (cardinality(arg_names) <= 20),
  request_id  text        NOT NULL CHECK (length(request_id) <= 100),
  PRIMARY KEY (org_id, id)
);
CREATE INDEX audit_log_recent ON audit_log (org_id, at DESC);
SELECT public.enable_company_rls('audit_log');
GRANT SELECT, INSERT ON audit_log TO stockroom_app;

-- ----------------------------------------------------------------- billing
-- Each company's plan, the Checkout sessions we started, and the Stripe
-- events already applied (step 20, unchanged in shape). A company with no
-- billing_accounts row is on the free plan.
--
-- One twist on the one-company rule: a Stripe webhook arrives knowing only a
-- Checkout session ID or a Stripe customer ID. So two tables get a second,
-- narrower SELECT key into exactly one row (app.stripe_session /
-- app.stripe_customer), set by src/platform/db.ts forStripeLookup in a READ
-- ONLY transaction after Stripe's signature check. Policies for the same
-- command are OR-ed, so these add one readable row and nothing writable.
CREATE TABLE billing_accounts (
  org_id                  text        PRIMARY KEY,
  plan                    text        NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'inventory', 'enterprise')),
  -- Stripe's subscription status as last reported, or 'none'.
  status                  text        NOT NULL DEFAULT 'none' CHECK (status ~ '^[a-z_]{1,30}$'),
  stripe_customer_id      text        UNIQUE CHECK (stripe_customer_id ~ '^cus_[A-Za-z0-9]{1,250}$'),
  stripe_subscription_id  text        UNIQUE CHECK (stripe_subscription_id ~ '^sub_[A-Za-z0-9]{1,250}$'),
  current_period_end      timestamptz,
  cancel_at_period_end    boolean     NOT NULL DEFAULT false,
  -- When Stripe created the last event we applied; an older event arriving
  -- late (Stripe does not promise order) is recorded and ignored.
  last_event_at           timestamptz,
  updated_at              timestamptz NOT NULL DEFAULT now()
);
-- One row per Checkout session our server created; `id` is sent to Stripe as
-- client_reference_id, and both must match in the webhook.
CREATE TABLE billing_checkouts (
  id                  uuid        PRIMARY KEY,
  org_id              text        NOT NULL,
  user_id             text        NOT NULL CHECK (length(user_id) <= 100),
  plan                text        NOT NULL CHECK (plan IN ('inventory')),
  stripe_session_id   text        NOT NULL UNIQUE CHECK (stripe_session_id ~ '^cs_[A-Za-z0-9_]{1,250}$'),
  created_at          timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz
);
CREATE INDEX billing_checkouts_company ON billing_checkouts (org_id, created_at DESC);
-- Every Stripe event handled, by Stripe's event ID: delivered twice, applied once.
CREATE TABLE stripe_events (
  event_id      text        PRIMARY KEY CHECK (event_id ~ '^evt_[A-Za-z0-9]{1,250}$'),
  org_id        text        NOT NULL,
  type          text        NOT NULL CHECK (length(type) <= 100),
  created_at    timestamptz NOT NULL,
  outcome       text        NOT NULL CHECK (outcome IN ('applied', 'stale', 'ignored')),
  processed_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX stripe_events_company ON stripe_events (org_id, processed_at DESC);
SELECT public.enable_company_rls('billing_accounts');
SELECT public.enable_company_rls('billing_checkouts');
SELECT public.enable_company_rls('stripe_events');
CREATE POLICY stripe_session_lookup ON billing_checkouts FOR SELECT
  USING (stripe_session_id = current_setting('app.stripe_session', true));
CREATE POLICY stripe_customer_lookup ON billing_accounts FOR SELECT
  USING (stripe_customer_id = current_setting('app.stripe_customer', true));
-- The connector never deletes billing history.
GRANT SELECT, INSERT, UPDATE ON billing_accounts TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON billing_checkouts TO stockroom_app;
GRANT SELECT, INSERT ON stripe_events TO stockroom_app;

-- ----------------------------------------------------------------- imports
-- A CSV import run in the background (Queues, SPEC.md 7.1): a supplier price
-- list, a stock count, or sales from the till. `imports` is the run;
-- `import_rows` records what happened to each CSV row (by its data row
-- number: 1 = the first row under the header), so the person who started it
-- can see exactly which rows failed and why.
CREATE TABLE imports (
  org_id      text        NOT NULL,
  import_id   integer     GENERATED BY DEFAULT AS IDENTITY,
  kind        text        NOT NULL CHECK (kind IN ('sales', 'count', 'price_list')),
  started_by  text        NOT NULL CHECK (length(started_by) <= 100),
  started_at  timestamptz NOT NULL DEFAULT now(),
  row_count   integer     NOT NULL CHECK (row_count BETWEEN 1 AND 5000),
  batch_count integer     NOT NULL CHECK (batch_count BETWEEN 0 AND 1000),
  finished_at timestamptz,
  -- Why it stopped early (the importer lost the right, the plan ran out, a
  -- batch kept failing), in words for the person.
  stopped_reason text CHECK (stopped_reason IS NULL OR length(stopped_reason) <= 300),
  PRIMARY KEY (org_id, import_id)
);
CREATE INDEX imports_this_month ON imports (org_id, started_at DESC);
CREATE TABLE import_rows (
  org_id      text    NOT NULL,
  import_id   integer NOT NULL,
  row_number  integer NOT NULL CHECK (row_number BETWEEN 1 AND 5000),
  outcome     text    NOT NULL CHECK (outcome IN ('imported', 'already_imported', 'failed', 'refused')),
  -- Why it failed or was refused, in words for the person; never a stack trace.
  reason      text    CHECK (reason IS NULL OR length(reason) <= 300),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id)
);
SELECT public.enable_company_rls('imports');
SELECT public.enable_company_rls('import_rows');
-- The consumer marks a run finished or stopped (UPDATE) and records each row
-- once (INSERT ... ON CONFLICT DO NOTHING: queue delivery is at least once).
GRANT SELECT, INSERT, UPDATE ON imports TO stockroom_app;
GRANT SELECT, INSERT ON import_rows TO stockroom_app;

-- A one-time upload link (SPEC.md 5, import_inventory_file): files over 200
-- rows are uploaded on our signed-in /imports page, not pasted into the chat.
-- The link names a random token; this row binds it to the company, the person
-- and the kind of import, for 15 minutes, once (used_at).
CREATE TABLE import_uploads (
  org_id      text        NOT NULL,
  token_hash  text        NOT NULL CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  user_id     text        NOT NULL CHECK (length(user_id) <= 100),
  kind        text        NOT NULL CHECK (kind IN ('sales', 'count', 'price_list')),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  PRIMARY KEY (org_id, token_hash)
);
SELECT public.enable_company_rls('import_uploads');
GRANT SELECT, INSERT, UPDATE ON import_uploads TO stockroom_app;
