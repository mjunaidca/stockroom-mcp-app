> **To be rewritten for Stockroom Inventory in Prompt I.** This file still describes the step 20 sales assistant (copied with the code in step 21). Its names, resources and threats are out of date: the sales tools, Durable Objects, Workflows, queues, Events, Skills and the dedicated tier were removed in Prompt E. Read SPEC.md and the code, not this file, until it is rewritten.

# Observability: where to look when something breaks

Stockroom's server is one Worker, `stockroom-inventory`. Everything below is in the Cloudflare dashboard: **Workers & Pages → stockroom-inventory → Observability** (Logs, Traces) and **Metrics**. Logs and traces are kept for every request (`head_sampling_rate: 1` in `wrangler.jsonc`) and expire after Cloudflare's retention period; they are for us, the operator. The audit log (`list_audit_log`, step 16) is different: a business record in Neon, kept, for each company's admins.

## What is recorded

| What | Where it comes from | Holds |
| --- | --- | --- |
| **One line per tool call** (`event: "tool_call"`) | `src/platform/telemetry.ts` | tool, orgId, userId, requestId, client, durationMs, outcome (`ok`, `error`, `forbidden`, `rate_limited`, `confirmation_asked`, `confirmation_refused`, `threw`), errorType, argNames. Level: info when ok, warn when the tool answered with an error, error when it threw |
| **Named events** (`event: "report_failed"`, `"events_publish_failed"`, ...) | `logEvent` in `src/platform/tenant.ts`, used across the code | the event plus orgId, userId, requestId and a few safe fields |
| **One line per queue batch** (`event: "queue_batch"`) | `src/index.ts` | queue, size, and the requestIds that sent its messages |
| **Traces** | Cloudflare, automatically, plus our spans (`src/platform/spans.ts`) | per request: `tool <name>` → `neon transaction`, `queue send`, `workflow start`; per queue batch: `queue consume`; D1, KV, Durable Object and fetch calls by Cloudflare itself |
| **Invocation logs and metrics** | Cloudflare | every request's status, CPU and wall time; requests, errors and CPU per Worker |

**Never recorded:** argument values, tool output, emails, names, tokens, secrets, SQL or its parameters, and the query string of any URL (`redact_query_string`, because OAuth sign-in URLs carry one-time codes). `test/telemetry.test.ts` checks the tool-call line has exactly the fields above and that a full call leaks no value, email, token or secret.

## The one key that joins everything: requestId

Every request gets a requestId (Cloudflare's `cf-ray`). It is on the tool-call line, on every named event, in every queue message and Workflow run (the tenant envelope from steps 12 and 13) and on the `queue_batch` line. A queue consumer and a Workflow run are separate invocations, so they are separate traces; **searching the requestId in Logs is how you follow one call through Neon, the queue and the Workflow.**

## When something breaks

**"My request failed" (a customer or a client).**
1. Logs: filter `event = tool_call` and `orgId = <their company>` around the time. The `outcome` says what the client saw.
2. `forbidden`: their role or the token's scope (step 16) refused it. `rate_limited`: they hit the 300 calls a minute or the write limit. `confirmation_*`: the confirmation was asked or refused. `error`: the tool answered with an error; look for a named event (`database_call_failed`, `embedding_failed`, ...) with the same requestId. `threw`: a bug; the same requestId shows the exception in the invocation log.
3. Traces: open the trace for that request to see which span took the time or failed.

**"It's slow."** Logs: `event = tool_call`, sort or group by `durationMs` per tool. Traces: compare `neon transaction` with the tool span. Metrics: wall time and CPU for the Worker.

**"The import never finished."** `event = import_started` gives the requestId and import id; the `queue_batch` lines with that requestId show the consumer runs; `import_envelope_retry`, `import_envelope_gave_up` and `import_envelope_dropped` say what failed. A message that failed every retry is in the dead-letter queue (`stockroom-inventory-imports-dlq`). The model can also ask `get_import_status`.

**"The report is stuck."** `event = report_started` gives the run id; the Workflow's own page (**Workers & Pages → Workflows → stockroom-inventory-sales-report**) shows each step, its retries and its status. `report_failed`, `report_refused`, `report_expired` say why it stopped.

**"A webhook never arrived."** `events_publish_failed` means the event was saved but its queue send failed, so no webhook went out (the event is still in `list_recent_events`; re-sending these automatically is in the backlog in NOTES.md). `event_delivery_gave_up` means the receiver kept failing; `webhook_verification_failed` and `webhook_unsubscribed` explain removed subscriptions.

**"Someone can't connect."** `tenant_refused` (the company or membership in the token is no longer valid), `client_metadata_*` (a client's metadata document was refused or could not be fetched).

**"Who did this?"** Not here: the audit log (`list_audit_log`, admins) answers it per company, from Neon.

## Known limits

- A call the SDK refuses before our code runs (an argument that fails its schema) has no tool-call line; only the invocation log shows the request. A model sending bad arguments is a signal we don't count yet.
- Logs and traces expire; anything that must be kept belongs in the audit log.
- Nothing alerts yet: someone has to look. Alerts on error rates (Cloudflare notifications or an OpenTelemetry backend) are a step 18 decision.
- Locally, `npm run dev` keeps the same traces and logs; query them at `http://localhost:8787/cdn-cgi/local/explorer/api/local/observability/query` (SQL over `spans` and `logs`).
