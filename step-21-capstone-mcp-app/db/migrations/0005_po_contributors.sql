-- 0005: who touched a purchase order, and which version of it was confirmed
-- (Step 21, review round 3). Additive only: new columns with defaults and a
-- new table; nothing existing changes meaning.
--
-- The self-approval rule used to check only created_by. But a supplier's
-- draft is shared: anyone may add lines to it and anyone may submit it. So an
-- admin could add $40,000 to a colleague's draft, submit it, and approve it.
-- Now every person who drafts lines on a PO, and whoever submits it, is
-- recorded, and none of them may approve it above the limit.

-- Everyone who added, changed or removed a line, or submitted it. The
-- creator is added too, so the rule reads one set.
CREATE TABLE po_contributors (
  org_id   text    NOT NULL,
  po_id    integer NOT NULL,
  user_id  text    NOT NULL CHECK (length(user_id) BETWEEN 1 AND 100),
  added_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, po_id, user_id),
  FOREIGN KEY (org_id, po_id) REFERENCES purchase_orders (org_id, po_id)
);
SELECT public.enable_company_rls('po_contributors');
GRANT SELECT, INSERT ON po_contributors TO stockroom_app;

-- The creators of POs that already exist are their first contributors.
INSERT INTO po_contributors (org_id, po_id, user_id)
SELECT org_id, po_id, created_by FROM purchase_orders
ON CONFLICT DO NOTHING;

-- Who submitted it last (shown in the refusal), and a version that goes up
-- on every change to its lines or status: an approval confirmation is sealed
-- to the version it showed, so a PO rejected, raised and resubmitted inside
-- the confirmation's 5 minutes can't be approved with the old "yes".
ALTER TABLE purchase_orders
  ADD COLUMN submitted_by text CHECK (length(submitted_by) BETWEEN 1 AND 100),
  ADD COLUMN version integer NOT NULL DEFAULT 1 CHECK (version >= 1);
