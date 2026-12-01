# Step 17 discussion

Muhammad's questions and decisions for this step, in order, with the why.

## Before prompt 1: the problem and three choices (2026-12-01)

Three nets for three failures: tests (code breaks), evals (the model stops choosing the right tool after a description changes), logs and traces (production surprises).

Checked in the Claude API's MCP connector docs: it supports tool calls only (no resources, so no widgets), the server must be public, the `authorization_token` is a bearer token we get ourselves, and the tools it calls really run.

Choices put to Muhammad (picks pending):
1. How the 30-prompt eval runs: (a) connector against live, (b) choice only from local tool list, (c) both, with a read-scope token for a few connector prompts. Claude's pick: (c).
2. When it runs: (a) every push in CI, (b) by hand before each deploy plus a manual Actions button. Claude's pick: (b).
3. Where logs go: (a) Cloudflare Workers Logs and traces only, (b) also an outside OpenTelemetry backend. Claude's pick: (a) now, field names OpenTelemetry-style.

## After prompt 1: teach-back (2026-12-01)

**Q1. Would a unit test have caught ChatGPT using `list_orders` for "anything new?"**
Muhammad: our tool design is wrong and confuses the reader; every tool should be a real-world task, not a CRUD call, so we need to rethink them; then unit tests plus behavioural tests that show which tool an LLM relies on, given all tools and an intent, across a series of calls.
Claude: right that no unit test catches it (every function works; the choice is wrong) and that a behavioural, multi-turn eval is the check. Partly right on design: some tools are already tasks (`prepare_order`, `start_sales_report`, `answer_business_question`); the real fault is overlap, e.g. four ways to ask "what's happening" (`list_orders`, `list_recent_events`, `get_sales_summary`, `answer_business_question`) and three ways to make an order (`create_order`, `prepare_order`, the draft tools). Proposed order: measure first (eval baseline), then redesign the failing tools, then re-measure.

**Q2. Why copy step 16's local databases instead of sharing them?**
Muhammad: local databases are for tests; we can tear them down and bring them up quickly at no cost.
Claude: true, and the bigger reason is isolation: step 17's migrations and test data can't change step 16, so step 16 stays runnable exactly as tagged.

**Q. Did these tool names come from the prompts, or did we infer them?** (Muhammad)
Mostly from the prompts: 23 of 30 names are written in step READMEs 04 to 15. Ours: `prepare_order` (the order form), `get_company_playbook`, `remove_policy_document`, `list_audit_log`, and the draft tools renamed from `add_to_draft`/`view_draft`/`clear_draft`/`submit_draft` to `*_order_draft`. The overlap is accretion: each step adds tools for its technology and no step reviews the set. Recorded as bootcamp feedback 3.

**Decision: the tool redesign moves to step 21; step 17 measures.** (Muhammad, 2026-12-01)
Muhammad: maybe the redesign belongs to step 21, and here we do testing and observability.
Agreed. Step 17 builds the behavioural eval (single prompts and multi-turn scenarios), records today's baseline with the failures named, and allows description-only fixes (no renames, so steps 05 to 16 keep their graded names; README prompt 4 already asks for description changes). Step 21 designs Stockroom Inventory's tools intent-first and uses this eval harness from day one, with step 17's baseline as the "before" evidence. Cost accepted: the overlapping tools stay live until step 20.
