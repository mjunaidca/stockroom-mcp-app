-- 0013: a report can be cancelled (Step 14, MCP Tasks).
--
-- tasks/cancel stops the report's Workflow run, and the row has to say so:
-- `cancelled`, with a reason saying who cancelled it. Widening the list of
-- allowed stages is additive: every row that was valid stays valid, and steps
-- 07 to 12 never read this table.
ALTER TABLE reports DROP CONSTRAINT reports_stage_check;
ALTER TABLE reports ADD CONSTRAINT reports_stage_check
  CHECK (stage IN ('collecting', 'awaiting_approval', 'published', 'refused', 'expired', 'failed', 'cancelled'));
