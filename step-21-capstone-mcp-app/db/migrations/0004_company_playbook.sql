-- 0004: each company's buying playbook (Step 21, Skills over MCP).
--
-- An owner or admin writes it with update_company_playbook: the house rules a
-- reorder review should follow (which suppliers to prefer, what to never
-- order, who signs off). The server renders it into the company's own
-- company-playbook skill, quoted as data, and serves it ONLY to members of
-- that company. Rules that must hold (the approval limit, the staff
-- adjustment limits) stay in code and settings; the playbook is judgment the
-- model should weigh, never a permission.
CREATE TABLE company_playbook (
  org_id      text        PRIMARY KEY,
  -- [{ "title": "...", "items": ["...", ...] }, ...], checked by the tool's schema.
  sections    jsonb       NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(sections) = 'array'),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text        NOT NULL CHECK (length(updated_by) <= 100)
);
SELECT public.enable_company_rls('company_playbook');
GRANT SELECT, INSERT, UPDATE ON company_playbook TO stockroom_app;
