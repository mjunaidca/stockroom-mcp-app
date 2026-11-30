-- 0010: each company's sales playbook (Step 10).
--
-- A company admin writes it with update_company_playbook; the server renders
-- it into the company's own company-playbook skill, quoted as data. Like the
-- settings (0007), it is per-company business data, so it lives in the
-- company's own sales database under forced row-level security.
--
-- ADDITIVE ONLY: a new table and nothing else. Steps 07 to 09 share these
-- databases and never read it, so they keep working.
--
-- The rules for each line (one line, an allowlist of characters, at most 200
-- characters) are checked by the tool's input schema before anything reaches
-- here; the database keeps the shape honest (a JSON array, at most 8
-- sections) as a second fence.
CREATE TABLE company_playbook (
  org_id text PRIMARY KEY,
  -- In the company's currency. NULL means no target is set.
  monthly_revenue_target numeric(14, 2) CHECK (monthly_revenue_target > 0),
  -- [{ "title": "Sign-off", "items": ["Orders over 500,000 need the sales manager's OK"] }, ...]
  sections jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(sections) = 'array' AND jsonb_array_length(sections) <= 8),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Who last changed it (a user ID from the auth database).
  updated_by text NOT NULL
);

ALTER TABLE company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON company_playbook FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Read, and upsert (INSERT ... ON CONFLICT DO UPDATE). No DELETE: clearing a
-- playbook saves an empty one, which the server simply doesn't list.
GRANT SELECT, INSERT, UPDATE ON company_playbook TO stockroom_app;
REVOKE TRUNCATE ON company_playbook FROM PUBLIC;
