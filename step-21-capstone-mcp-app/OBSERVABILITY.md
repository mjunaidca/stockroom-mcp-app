# Stockroom Inventory: observability

Where to look when something breaks. Stockroom Inventory is one Worker, `stockroom-inventory` (staging: `stockroom-inventory-staging`). Everything operational is in the Cloudflare dashboard: **Workers & Pages → stockroom-inventory → Observability** (Logs and Traces) and **Metrics**.

`wrangler.jsonc` turns on Workers Logs and traces for every request (`head_sampling_rate: 1`) and sets `redact_query_string`, because OAuth sign-in URLs carry one-time codes in the query string. Logs and traces expire after Cloudflare's retention period; they are for us, the operator. The **audit log** is different: a business record in Neon, kept, per company (below).

## What is recorded

| What | Where it comes from | Holds |
|---|---|---|
| **One line per tool call** (`event: "tool_call"`) | `traceTools` in `src/platform/telemetry.ts` | `tool`, `orgId`, `userId`, `requestId`, `client` (the OAuth client's public ID), `durationMs`, `outcome`, `errorType` (only when it threw), `argNames` (argument **names**, never values). Level: info when `ok`, warn when the tool answered with an error, error when it threw |
| **One span per tool call** (`tool <name>`) | the same wrapper | `gen_ai.tool.name`, `stockroom.org_id`, `enduser.id`, `stockroom.request_id`, `stockroom.outcome`, `error.type` |
| **One span per database transaction** (`neon transaction`) | `forTenant` and `forStripeLookup` in `src/platform/db.ts` (via `src/platform/spans.ts`) | read-only or read-write, never SQL or parameters |
| **Named events** | `logEvent` in `src/platform/tenant.ts`, used across the code | the event plus `orgId`, `userId`, `requestId` and a few safe fields (IDs, counts, fixed words) |
| **One line per queue batch** (`event: "queue_batch"`) and a `queue consume` span | the `queue()` handler in `src/index.ts` | queue name, batch size, and up to 20 `requestId`s that sent its messages |
| **Invocation logs and metrics** | Cloudflare | every request's status, CPU and wall time; requests, errors and CPU per Worker |

The `outcome` values are `ok`, `error`, `forbidden`, `rate_limited`, `confirmation_asked`, `confirmation_refused` and `threw`. They are read from the reply the client got (`outcomeOf` in `src/platform/audit.ts`), and `test/audit.test.ts` pins the phrases they depend on.

**Never recorded:** argument values, tool output, emails, names, tokens, secrets, SQL or its parameters. A database error is logged only as its Postgres code, constraint and table (`describeDbError`). `test/telemetry.test.ts` checks the tool-call line ("a write: argument names only, never the values"), and `test/audit.test.ts` checks a full flow prints no secret or token in any log line or reply.

### Named events you will see

| Area | Events |
|---|---|
| Access | `tenant_refused` (valid token, but not a member, or the company is missing from the registry), `rate_limited` (with `scope: "mcp_calls"` or `"writes"`), `write_limit_failed`, `client_metadata_fetch_failed`, `client_metadata_fetch_threw`, `client_metadata_redirect_refused` |
| Confirmations | `confirmation_requested`, `confirmation_declined`, `confirmation_refused` |
| Inventory | `reorder_review_shown`, `stock_adjusted`, `product_saved`, `supplier_saved`, `po_drafted`, `po_submitted`, `po_approved`, `po_rejected`, `po_sent`, `po_cancelled`, `delivery_received` |
| Imports | `import_link_made`, `import_started`, `import_queue_failed`, `import_batch_done`, `import_batch_refused`, `import_batch_retry`, `import_batch_dead` |
| People and settings | `member_invited`, `member_removed`, `company_settings_updated`, `company_directory_failed` |
| Billing | `stripe_webhook`, `stripe_webhook_refused`, `billing_refused`, `stripe_double_payment`, `upgrade_link_offered`, `upgrade_link_answered` |
| Failures | `database_call_failed` (a tool could not reach Neon; with the Postgres code), `audit_write_failed` |

## The audit log

Every write tool and every admin tool (even read-only ones, such as `list_company_members` and `check_import`) adds a row to `audit_log` in Neon (`src/platform/audit.ts`): who, which client, which tool, the outcome, the argument names and the `requestId`. It is per company under row-level security and append-only for the Worker. A refused call (forbidden, rate limited, confirmation refused) is recorded too.

An owner or admin asks for it in the chat (`list_audit_log`, by tool, with who by email). For anything older or wider, query the table as the Neon owner (Neon's SQL editor on the right branch), filtered by `org_id`, and join it to the logs by `request_id`.

## The key that joins everything: requestId

Every `/mcp` request gets a `requestId` (Cloudflare's `cf-ray`). It is on the tool-call line, on every named event, in the audit row, and in every import queue message (the tenant envelope), so it appears in the `queue_batch` line and the consumer's events. A queue batch is a separate invocation with its own trace, so **searching the `requestId` in Logs is how you follow one call from the tool to the queue consumer.**

## How do I answer...

**"My import never finished."**
1. Ask the model to run `check_import` with the import ID (an admin tool). It says `in_progress`, `finished`, `stopped` (with the reason, such as the importer no longer being an admin) or `stalled` (nothing written for 15 minutes), with counts per outcome and the first 20 failed or refused rows and why.
2. In Logs, find `event = import_started` for that `importId`: it gives the `requestId`, the number of rows and batches.
3. Search that `requestId`: `queue_batch` lines show the consumer ran; `import_batch_done` per batch; `import_batch_refused` (with `reason: not_a_member` or `not_admin`) means the importer lost their right; `import_batch_retry` means a batch threw and will be retried; `import_batch_dead` means it failed 5 times and the DLQ (`stockroom-inventory-imports-dlq`) marked its rows failed.
4. `import_queue_failed`: the queue refused the batches; the import was stopped at once, the person was told, and it didn't use a monthly import. Stalled with no `queue_batch` lines and no `import_queue_failed`: the batches were lost after queueing. Either way, running the same file again is safe: rows already imported are skipped.

**"This PO won't send" (or submit, approve, cancel).** The reason is in the tool's reply, not in the logs: every PO move asks `decide()` in `src/inventory/purchasing/rules.ts`, and a refusal says what the PO's status is and what it can do from there (for example "PO-7 is submitted, so it can't be sent. From submitted it can only be: approve, reject, cancel."). The log shows only `event = tool_call`, `tool = send_purchase_order`, `outcome = error`. Ask the person what the reply said, or call `track_purchase_orders` with the `po_number` to see its status. `outcome = forbidden` instead means the role or scope refused it.

**"Someone is being rate limited."** Logs: `event = rate_limited` with their `userId`. `scope: "mcp_calls"` is the 300-calls-a-minute ceiling on `/mcp` (answered with HTTP 429 and `Retry-After: 60`); `scope: "writes"` with a `tool` is the 20-writes-a-minute limit. Both are per person and approximate (counted per Cloudflare location). A burst of them from one person is usually a runaway script or a loop in the model; `write_limit_failed` means the limiter itself could not be reached, and the write was refused (fail closed).

**"A request failed."** Filter `event = tool_call` and `orgId = <their company>` around the time; the `outcome` says what the client saw. `error`: look for `database_call_failed` with the same `requestId`. `threw`: a bug; the invocation log for that request has the exception. Then open the trace to see which span failed or took the time.

**"It's slow."** Group `tool_call` lines by `tool` and look at `durationMs`; open a trace and compare the `neon transaction` spans with the tool span. Metrics show wall time and CPU for the Worker.

**"Someone can't connect."** `tenant_refused` (they were removed, or the company is missing from the registry) or a `client_metadata_*` event (the client's metadata document was refused or could not be fetched).

**"A plan didn't change after paying."** `stripe_webhook` lines show each event's type and outcome; `stripe_webhook_refused` means a bad signature (`reason: bad_signature`) or a session whose `client_reference_id` doesn't match the one we stored (`reason: reference_mismatch`). A `409` answer to Stripe is normal: a subscription event that arrived before its checkout is retried by Stripe later.

## Business outcomes (what a pilot measures)

Screens prove the product works; these numbers prove it is worth paying for. Each is a log event with counts and no content (no product names, no notes), per company, so a pilot reads them from Workers Logs without touching business data:

| Question for the client | Event and fields | How to read it |
| --- | --- | --- |
| Is the weekly review used? | `reorder_review_shown`: `suppliers`, `lines`, `value` | Reviews per week per company |
| Does it turn into orders? | `po_drafted` (`lines`) after a `reorder_review_shown` from the same `userId` the same day | Drafts made from reviews ÷ reviews shown |
| Is the owner a bottleneck? | `po_approved`: `waitedHours` (since it was submitted), `total` | Median approval lead time; before Stockroom, ask how long a big order waits |
| Is the shelf right? | `stock_adjusted`: `kind`, `change` | Adjustments and count differences per week; they should fall as counts settle |
| Are stockouts falling? | `show_inventory_dashboard` low-stock part, or `check_stock` with `only_low` | Products at 0 on hand among the top 50 sellers, weekly |

The baseline comes from the discovery call (CLIENT.md, "What is evidence and what is an assumption"): how long the Monday order takes today and how often a big order waits.

## Known limits

- A call the SDK refuses before our code runs (an argument that fails its schema) has no tool-call line; only the invocation log shows it.
- Logs and traces expire; anything that must be kept belongs in the audit log.
- Nothing alerts yet: someone has to look.
- Locally, `npm run dev` keeps the same logs and traces, queryable at `http://localhost:8787/cdn-cgi/local/explorer/api/local/observability/query`.
