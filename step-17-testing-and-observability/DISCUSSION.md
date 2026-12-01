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

## The step's choices (2026-12-01)

Muhammad's picks: 1 (b) evals by hand before each deploy, plus a manual Actions button, and run them with Claude Code headless (`claude -p`) on his subscription instead of the API; 2 Sonnet 5.5 only; 3 (b) three runs per case, pass at 2 of 3, report consistency; 4 (b) a few read-only prompts through the real connector, and asked for a staging deployment; 5 (a) Cloudflare logs and traces only; 6 (a) IDs, tool, duration, outcome, error type, argument names, never values or personal data; 7 the split (noisy test errors and the failed-send sweep here; retention job, DNS check, consent tick boxes, delivery-note field in step 18).

Claude on headless: checked `claude --help` (2.1.333): `--tools ""` removes the built-in tools, `--strict-mcp-config` with `--mcp-config` attaches only our server, `--system-prompt` replaces the coding prompt, `--output-format stream-json` shows every tool call in order, so multi-turn behaviour is visible. It is a real MCP client (it lists and calls tools itself), so it is closer to claude.ai than a hand-written loop. Costs: counts against the subscription's usage limits; still not claude.ai's own system prompt.

## Where step 17 ends and step 18 begins (2026-12-01)

Muhammad: it felt like we were doing step 17 and step 18 work together; define what belongs to 18, and decide choice 4.
Checked step 18's README: it owns dev/staging/production environments, custom domain, per-environment secrets and Neon branches, CI that gates deploys, releases and rollbacks, and the cross-client test plan.
Rule: **step 17 proves and sees the server as it is; step 18 changes how it is shipped.**
- Step 17: tests (gap audit, noisy errors), the behavioural eval and its baseline (Claude Code headless, local), a short read-only connector check, structured logs, spans, traces, metrics, OBSERVABILITY.md, CI that runs tests on push, deploy to `stockroom-mcp` as every step does.
- Step 18: staging, environments, promotion, CI deploy gate (the eval becomes a release gate there), rollbacks.
- Choice 4 decided: (b), the connector check runs through a temporary Cloudflare tunnel to the local server; staging is step 18.
- Correction to choice 7: the failed-send sweep is a fix, not observation. Step 17 adds the log and the query that reveal a failed send; the automatic re-send goes to the backlog with the other carry-overs (audit retention, DNS check, consent tick boxes, delivery-note field), which fit no step's core and are picked up where a step needs them.

**Correction: choice 4 dropped.** (Muhammad asked: does step 17 expect evals in GitHub CI, or local evals before commit?)
The README: CI runs the **tests** on every push (prompt 6); the eval is a script run by hand (prompt 4), and the checklist asks for "results from the automated run and from the manual pass". The README used the Claude API connector only as its way to automate the run. Claude Code headless already is our automated run, so a separate connector check through a tunnel added cost and nothing new. Removed. Evals run locally before a deploy that changes tool wording, not on every commit.

## After prompt 2: teach-back

**Q1. Why is a deliberate false alarm on a reworded tool useful?**
Muhammad: if it fires due to a model change or anything, we are the first to know that a false condition can now get hit.
Claude: half right. It is about being first to know, but it fires only when *our* wording changes, never when a model changes (the eval and the manual pass catch that). The point: no test can judge whether the model still picks the right tool, so the alarm hands that judgement to a person and says "run the eval before this ships".

**Q2. Why does a coverage target make tests worse than a one-time report?**
Muhammad: because with models it's an average, not deterministic.
Claude: that is the right answer to the earlier question (why an eval needs a pass rate). Coverage is about our code, which is deterministic. A target makes the number the goal (Goodhart's law): people write tests that run lines without checking anything, and the percentage rises while the safety doesn't. A one-time report is used to find holes, not to be satisfied.

## After prompt 4: teach-back

**Q1. Every case passed 3 of 3. Does that mean our tools are well designed?**
Muhammad: it just means the model is able to pick the one we expect.
Claude: right. And we wrote the 30 cases knowing the tools, so the requests lean toward the descriptions' own words. Real users phrase things differently, and other models (ChatGPT) read the same words differently. A pass is evidence that the descriptions work for Claude on our phrasing, not proof of good design; the manual pass and real logs widen it.

**Q2. Why must the eval's system prompt never name a tool?**
Muhammad: because it's intent testing; naming the tool would hand over the call.
Claude: right. A prompt that says "use list_recent_events for what's new" would pass case 01 even with a bad description, so the eval would measure the prompt, not the thing we change and ship.

## After prompt 5: teach-back

**Q1. Why log only argument names, when values would make debugging easier?**
Muhammad: we would leak data in traces.
Claude: right. Logs leave our database for Cloudflare's, anyone with dashboard access can read them, they may be exported later, and a customer's email there is personal data we can't delete on request. Names tell us enough to debug (which fields were sent); the values stay in Neon, under row-level security.

**Q2. Why are the audit log and the tool-call log two different things?**
Muhammad: audit is about actions taken by users; tracing tracks all the steps (spans) in a call.
Claude: right, and the deeper split is who reads it and how long it lives. The audit log is a business record: per company, read by that company's admins, kept in Neon. The tool-call log and traces are for us, the operator: every call, every company, and they expire.
