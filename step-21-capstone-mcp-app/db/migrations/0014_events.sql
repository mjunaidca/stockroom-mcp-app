-- 0014: business events (Step 15, the MCP Events extension).
--
-- Two tables, both per company under forced row-level security like every
-- business table. ADDITIVE ONLY: steps 07 to 14 share these databases and
-- never read them.
--
-- events: the outbox. create_order writes an event row in the SAME
-- transaction as the order, so an order never exists without its event, and
-- an event never exists for an order that rolled back. Delivery (a client
-- polling, a webhook POST from the queue) reads from here afterwards, as
-- often as it needs to.
CREATE TABLE events (
  org_id      text        NOT NULL,
  -- The position in this company's stream. Polls ask "after seq N", and the
  -- cursor a client holds is this number (wrapped, see src/events.ts).
  -- Event writers take a per-company lock first (src/events.ts), so within a
  -- company a higher seq is always committed after a lower one and a poll
  -- can never skip an event that commits late.
  seq         bigint      GENERATED ALWAYS AS IDENTITY,
  -- The ID every delivery of this event carries (evt_<uuid>), so a client
  -- that gets it twice can ignore the copy.
  event_id    text        NOT NULL CHECK (event_id ~ '^evt_[0-9a-f-]{36}$'),
  name        text        NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  -- The payload: small, IDs and numbers only (src/events.ts documents each).
  data        jsonb       NOT NULL CHECK (jsonb_typeof(data) = 'object' AND length(data::text) <= 2000),
  -- "Only once" for events that must happen once: sales.threshold_reached
  -- uses 'threshold:<YYYY-MM>', so two orders crossing the target at the
  -- same moment still make one event. NULL for events that may repeat.
  once_key    text,
  PRIMARY KEY (org_id, seq),
  UNIQUE (org_id, event_id),
  UNIQUE (org_id, once_key)
);

CREATE INDEX events_by_name ON events (org_id, name, seq);

ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE events FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON events FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Written once, read many times. No UPDATE: an event is a fact about the
-- past. No DELETE for the connector: clean-up of old events is an operator
-- job (owner role), not something a tool can do.
GRANT SELECT, INSERT ON events TO stockroom_app;
REVOKE TRUNCATE ON events FROM PUBLIC;

-- event_subscriptions: webhook subscriptions (events/subscribe). Poll needs
-- no stored subscription: the client keeps its own cursor.
--
-- Kept here, not in each user's Durable Object, because delivery asks one
-- question: "who in THIS company wants order.created?". That is one query
-- here, and row-level security keeps it inside the company.
CREATE TABLE event_subscriptions (
  org_id          text        NOT NULL,
  -- sub_<random>, the X-MCP-Subscription-Id on every delivery.
  subscription_id text        NOT NULL CHECK (subscription_id ~ '^sub_[0-9a-f]{32}$'),
  -- Who subscribed (a user ID from the auth database). Every delivery
  -- re-checks that this person is still a member of the company.
  user_id         text        NOT NULL,
  event_name      text        NOT NULL CHECK (event_name IN ('order.created', 'sales.threshold_reached')),
  url             text        NOT NULL CHECK (url ~ '^https://' AND length(url) <= 500),
  -- The client's signing secret (whsec_...), ENCRYPTED with a key derived
  -- from the Worker's secret (src/webhooks.ts). A copy of this table alone
  -- can't be used to forge deliveries to the client.
  secret_sealed   text        NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- The client must subscribe again before this, or deliveries stop.
  refresh_before  timestamptz NOT NULL,
  -- The last event delivered (its seq), so a refresh can report a cursor.
  last_seq        bigint,
  last_delivery_at timestamptz,
  -- connection_refused | timeout | tls_error | http_4xx | http_5xx | challenge_failed
  last_error      text,
  failed_since    timestamptz,
  PRIMARY KEY (org_id, subscription_id),
  -- The spec's subscription key: the same person, URL and event is the
  -- same subscription (a repeat subscribe refreshes it).
  UNIQUE (org_id, user_id, url, event_name)
);

ALTER TABLE event_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON event_subscriptions FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON event_subscriptions TO stockroom_app;
REVOKE TRUNCATE ON event_subscriptions FROM PUBLIC;
