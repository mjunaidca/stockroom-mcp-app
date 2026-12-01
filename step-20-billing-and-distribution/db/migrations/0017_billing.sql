-- 0017: billing (Step 20): each company's plan, the Checkout sessions we
-- started, and the Stripe events we have already applied.
--
-- Where: these tables are read and written ONLY in the shared database, for
-- every company, dedicated-tier ones included (src/billing.ts routes there on
-- purpose). A plan is control data, like the tenant registry: one place to
-- look, whichever database holds the company's sales. The migration runner
-- creates them in every database (one migration list for all), so they also
-- exist, empty and unused, in a dedicated company's database.
--
-- Row-level security, with one twist. A Stripe webhook arrives with no
-- company: it only knows a Checkout session ID or a Stripe customer ID. So
-- two tables have a second, narrower key into exactly one row:
--   billing_checkouts: the row whose stripe_session_id = app.stripe_session
--   billing_accounts:  the row whose stripe_customer_id = app.stripe_customer
-- The webhook sets that key (from an event whose Stripe signature it has
-- verified) in a READ ONLY transaction, reads the company, and then does all
-- its writes in a normal transaction for that company. No role skips the
-- policies, and a key that names no row opens nothing.
--
-- ADDITIVE ONLY: new tables; steps 07 to 19 never read them. A company with
-- no billing_accounts row is on the free plan.

CREATE TABLE billing_accounts (
  org_id                  text        PRIMARY KEY,
  plan                    text        NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'team', 'enterprise')),
  -- Stripe's subscription status as last reported (active, past_due,
  -- canceled, ...), or 'none' for a company that never subscribed.
  status                  text        NOT NULL DEFAULT 'none' CHECK (status ~ '^[a-z_]{1,30}$'),
  stripe_customer_id      text        UNIQUE CHECK (stripe_customer_id ~ '^cus_[A-Za-z0-9]{1,250}$'),
  stripe_subscription_id  text        UNIQUE CHECK (stripe_subscription_id ~ '^sub_[A-Za-z0-9]{1,250}$'),
  current_period_end      timestamptz,
  cancel_at_period_end    boolean     NOT NULL DEFAULT false,
  -- When Stripe created the last event we applied. An event older than this
  -- arriving late (Stripe does not promise order) is recorded and ignored.
  last_event_at           timestamptz,
  updated_at              timestamptz NOT NULL DEFAULT now()
);

-- One row per Checkout session our server created. The ID we send to Stripe
-- as client_reference_id is `id`; Stripe sends both back in the webhook, and
-- both must match this row.
CREATE TABLE billing_checkouts (
  id                  uuid        PRIMARY KEY,
  org_id              text        NOT NULL,
  -- Who started it (an admin of the company at that moment).
  user_id             text        NOT NULL CHECK (length(user_id) <= 100),
  plan                text        NOT NULL CHECK (plan IN ('pro', 'team')),
  stripe_session_id   text        NOT NULL UNIQUE CHECK (stripe_session_id ~ '^cs_[A-Za-z0-9_]{1,250}$'),
  created_at          timestamptz NOT NULL DEFAULT now(),
  completed_at        timestamptz
);

CREATE INDEX billing_checkouts_company ON billing_checkouts (org_id, created_at DESC);

-- Every Stripe event we have handled, by Stripe's event ID: the same event
-- delivered twice changes the plan once. Kept with the outcome, so "why did
-- Alpha's plan change?" has an answer.
CREATE TABLE stripe_events (
  event_id      text        PRIMARY KEY CHECK (event_id ~ '^evt_[A-Za-z0-9]{1,250}$'),
  org_id        text        NOT NULL,
  type          text        NOT NULL CHECK (length(type) <= 100),
  created_at    timestamptz NOT NULL,
  outcome       text        NOT NULL CHECK (outcome IN ('applied', 'stale', 'ignored')),
  processed_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX stripe_events_company ON stripe_events (org_id, processed_at DESC);

ALTER TABLE billing_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_accounts FORCE ROW LEVEL SECURITY;
ALTER TABLE billing_checkouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_checkouts FORCE ROW LEVEL SECURITY;
ALTER TABLE stripe_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_events FORCE ROW LEVEL SECURITY;

-- The usual one-company rule, for every table.
CREATE POLICY one_company ON billing_accounts FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY one_company ON billing_checkouts FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY one_company ON stripe_events FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The webhook's narrow keys: SELECT only, exactly one row, never a write.
-- Policies for the same command are OR-ed, so these add one row to what a
-- transaction can READ, and nothing to what it can write.
CREATE POLICY stripe_session_lookup ON billing_checkouts FOR SELECT
  USING (stripe_session_id = current_setting('app.stripe_session', true));
CREATE POLICY stripe_customer_lookup ON billing_accounts FOR SELECT
  USING (stripe_customer_id = current_setting('app.stripe_customer', true));

-- The connector never deletes billing history.
GRANT SELECT, INSERT, UPDATE ON billing_accounts TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON billing_checkouts TO stockroom_app;
GRANT SELECT, INSERT ON stripe_events TO stockroom_app;
REVOKE TRUNCATE ON billing_accounts, billing_checkouts, stripe_events FROM PUBLIC;
