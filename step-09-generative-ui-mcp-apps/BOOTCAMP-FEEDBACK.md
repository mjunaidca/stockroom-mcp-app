# Step 09 bootcamp feedback

Issue-ready findings for panaversity/learn-mcp.

## 1. Prompt 1 asks for a new Neon branch even when widgets add no schema

- **Where:** step-09 README, instruction 1.
- **Problem:** Step 09 adds UI only; it needs no new table. A new branch per step multiplies Hyperdrive configs and app-role passwords for nothing. (Same pattern as step 08 feedback #1.)
- **Proposed fix:** say "create a step-09 branch only if this step changes the schema; otherwise reuse step 08's database".

## 2. compatibility_date "the day the step is created" can fail the tests

- **Where:** AGENTS.md tech stack, every step's copy prompt.
- **Evidence:** with `compatibility_date` 2026-11-30 at 04:13 in UTC+5, `npm test` failed with `ERR_FUTURE_COMPATIBILITY_DATE` (Miniflare goes by UTC, where it was still 2026-11-29).
- **Proposed fix:** "set it to today's date in UTC, or yesterday".
