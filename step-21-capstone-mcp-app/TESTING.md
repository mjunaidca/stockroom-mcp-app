> **To be rewritten for Stockroom Inventory in Prompt I.** This file still describes the step 20 sales assistant (copied with the code in step 21). Its names, resources and threats are out of date: the sales tools, Durable Objects, Workflows, queues, Events, Skills and the dedicated tier were removed in Prompt E. Read SPEC.md and the code, not this file, until it is rewritten.

# Testing plan (step 17)

What can go wrong with Stockroom's server, which net catches it, and what we still need to add. Step 17 proves and watches the server as it is; staging, release gates and rollbacks are step 18.

## Three nets, three kinds of failure

| Net | Catches | Can't catch | Runs |
| --- | --- | --- | --- |
| **Unit tests** | One function giving a wrong answer: a total, a cursor, a sealed confirmation that should fail | Whether the pieces work together; whether the model uses them | Every push (CI), free |
| **Integration tests over MCP** | A real call as a signed-in person going wrong end to end: auth, scopes, role, row-level security, the Durable Object, the queue consumer, the Workflow, an event | Which tool a model *chooses* | Every push (CI), free |
| **Isolation tests** (part of integration) | Company A seeing or changing company B's data, by any door | Same as above | Every push (CI), free |
| **Behavioural eval** | The model choosing the wrong tool, wrong arguments, or the wrong next tool across several turns, after a description changes | Bugs inside a tool (it only looks at choices) | By hand before a deploy, costs subscription usage |
| **Manual pass in each client** | What only the real app does: claude.ai's own prompt, ChatGPT's model, the widget really showing, the confirmation form | Anything at scale or repeatably | Once per step, by hand |
| **Logs, traces, metrics** (prompt 5) | What none of the above predicted, after it happens | Nothing in advance | Always on, in production |

## What the server has, and where it is already tested

Counted from the code on 2026-12-01: 30 tools, 361 tests in 34 files, all run inside the Workers runtime (workerd) with real bindings against local Postgres.

| Part | Tests today |
| --- | --- |
| Sign-in, tokens, scopes, Origin | `auth`, `scopes`, `hardening` |
| Tenant context, router, shared and dedicated databases | `tenancy/*` (56 tests) |
| Cross-tenant attacks (guessed IDs, copied cursors, injected claims, caches, replayed confirmations, audit log) | `tenancy/cross-tenant`, `isolation`, `events-isolation`, `data-matrix` |
| Sales tools (orders, summary, questions, schema) | `sales`, `orders` |
| Search and policies (pgvector) | `search`, `embed`, `policy-admin`, plus the retrieval question set (`npm run eval:retrieval`) |
| Widgets (MCP Apps) | `widgets` |
| Skills over MCP, playbooks | `skills`, `playbook` |
| Durable Objects (draft order, write limit) | `draft`, `write-limit`, `tenancy/user-state` |
| Queues (bulk import) | `import-start`, `import-consumer` |
| Workflows and Tasks (sales report) | `sales-report`, `report-tools`, `report-approval`, `tasks` |
| Events | `events`, `event-flow`, `events-isolation` |
| Confirmations, injection, audit | `confirm`, `injection`, `audit` |
| Clean-up alarms | `cleanup` |

Every one of the 30 tools is called by name in at least two test files.

## Gaps (the work for prompts 3 to 5)

1. **No test notices a reworded tool.** A description change passes every test, and that change is exactly Stockroom's worry. Add a **tool contract test**: it reads `tools/list` and checks that every tool has a description, the right annotations (`readOnlyHint`, `destructiveHint`) and bounded inputs, and compares names and descriptions with a recorded snapshot. A wording change then fails on purpose until someone updates the snapshot, and the snapshot diff is the signal to run the eval.
2. **Expected errors hide real ones.** About 12 "uncaught exception" lines print on every green run (cancelled reports, a database that stays down on purpose, an approval that times out). A real new error would drown in them. Silence exactly those known messages, and make any *other* uncaught error fail the run.
3. **No behavioural eval.** The whole of prompt 4 (below).
4. **No log tests.** Done in prompt 5: `test/telemetry.test.ts` checks the tool-call line's exact fields and that a full call leaks no value, email, token or secret.
5. **We don't know which branches are untested.** Run a coverage report once (Cloudflare's Vitest integration supports Istanbul coverage), read it for real holes, and fix only what matters. A report, not a gate: a coverage percentage rewards testing easy lines.

### What prompt 3 found

- Contract rules: all 30 tools already pass (every input bounded by a limit, pattern or enum; annotations complete; destructive tools confirm).
- Coverage (2026-12-01): 91% of statements, 84% of branches. Read for holes, not for the number. The hole that mattered: which company a sign-in connects (`src/platform/auth/company-choice.ts`) had never run in a test, because tests mint tokens directly. Now tested. Other low spots are error paths already covered by name in other tests (database down, webhook retries) or Better Auth wiring that only runs in the browser flow (checked by hand in each client).

## The behavioural eval (prompt 4)

- **Cases:** 30. Twenty single prompts and ten short conversations (two to four turns), from a sales manager (admin) and staff, in plain words. Each names the expected tool (or a short list when two are honestly right), the arguments that matter and, through the tool, the widget. Near neighbours are deliberate: "anything new?", "how are we doing this month?", "order 5 chairs for Karachi" versus "start an order and I'll add more".
- **Runner:** Claude Code headless (`claude -p`) with only our server attached (`--strict-mcp-config`, `--tools ""`), a short sales-assistant system prompt instead of the coding one, model Sonnet 5.5, against the **local** server and databases signed in as a seeded test person, so writes are harmless and the data is the same every run.
- **Judging:** we read the tool calls in order from `--output-format stream-json`. Each case runs three times and passes if at least two match; the report also says how consistent it was (3 of 3, 2 of 3).
- **Output:** a results table per run in `evals/results/`, and the manual pass tables for claude.ai, Claude Desktop and ChatGPT.
- **Where it runs:** on the laptop, by hand, before a deploy that changed a tool's wording (the contract test tells you when). Not in CI and not on every commit: it costs subscription usage. CI runs only the free tests. This headless run is the README's "automated run"; it replaces the Claude API connector the README names (decided in DISCUSSION.md).
- **What we do with failures:** description-only fixes now (no renames: steps 05 to 16 are graded on these names). The overlap itself is redesigned in step 21, using this eval and today's baseline as the "before".

### Baseline (2026-12-01)

30/30 cases pass, each 3 of 3 runs, with Sonnet 5.5 through Claude Code. The descriptions are clear enough for Claude; the live ChatGPT miss on "anything new?" points at the client's model, so the manual pass in ChatGPT is the check that matters for it.

## Not in step 17

Staging and production environments, CI that blocks a deploy, rollbacks (step 18). The backlog in NOTES.md (audit retention, DNS check, consent tick boxes, delivery-note field, re-sending failed events).
