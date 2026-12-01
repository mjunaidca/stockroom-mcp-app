-- 0016: the audit log (Step 16): who did what, when, with what result.
--
-- One row per call to a tool that changes something or is admin-only, and
-- per refusal (no permission, rate limited, confirmation asked or refused).
-- Answers a client's "who removed Ali, and when?" for as long as we keep it,
-- not for the few days Workers Logs keep log lines.
--
-- What it never holds: argument VALUES (they can be personal data or a
-- secret), tokens, or the text a tool returned. Only the argument NAMES.
--
-- Append-only for the Worker: the connector may INSERT and SELECT, never
-- UPDATE or DELETE, so a bug or an attacker inside the Worker can't rewrite
-- history. Cleaning up old rows is an owner job (prompt 6 notes, step 17).
--
-- ADDITIVE ONLY: a new table; steps 07 to 15 never read it.
CREATE TABLE audit_log (
  org_id      text        NOT NULL,
  id          bigint      GENERATED ALWAYS AS IDENTITY,
  at          timestamptz NOT NULL DEFAULT now(),
  -- The person (a user ID from the auth database), and the client app
  -- they used (the token's azp, such as https://claude.ai/...).
  user_id     text        NOT NULL CHECK (length(user_id) <= 100),
  client_id   text        CHECK (length(client_id) <= 300),
  tool        text        NOT NULL CHECK (tool ~ '^[a-z][a-z0-9_]{0,63}$'),
  outcome     text        NOT NULL CHECK (outcome IN ('ok', 'error', 'forbidden', 'rate_limited', 'confirmation_asked', 'confirmation_refused')),
  arg_names   text[]      NOT NULL DEFAULT '{}' CHECK (cardinality(arg_names) <= 20),
  request_id  text        NOT NULL CHECK (length(request_id) <= 100),
  PRIMARY KEY (org_id, id)
);

CREATE INDEX audit_log_recent ON audit_log (org_id, at DESC);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON audit_log FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON audit_log TO stockroom_app;
REVOKE TRUNCATE ON audit_log FROM PUBLIC;
