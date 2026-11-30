# Step 12 discussion

Questions, answers and decisions, in order. Claude writes this file; Muhammad's own words go in NOTES.md under "In my words".

## Prompt 2: the plan (2026-11-30)

### The problem in plain words

Indus Retail joins Stockroom with three years of orders in a spreadsheet: say 1,000 rows. Today the only way in is `create_order`, one order per tool call.

- **One call per order:** the model would make hundreds of calls. Slow, expensive in tokens, and it would hit our own write limit from step 11 (10 at once, then one every 6 seconds) within seconds.
- **One giant call that inserts everything:** the tool call waits for every insert. Chat clients give up on a tool after a while, a Neon cold start or one blip halfway leaves 400 orders in and 600 out, and nobody knows which. The model retries, and now the first 400 exist twice.

Who it hurts: the company admin onboarding (a half-finished import they can't trust), and every other company sharing the database (one big burst of writes slows everyone).

**How we will know it is solved:** the admin pastes the CSV, the chat answers within a second with an import ID, the chat keeps working while rows load, a status check shows "980 written, 20 failed, and why", and running the same import again (or Cloudflare delivering a message twice) never creates a second copy of any order.

### The idea: a queue is a to-do tray between two people

The tool (the **producer**) does only the quick part: check the file, cut it into small envelopes of 50 rows, drop them in a tray, and say "got it, import imp_123". The Worker's `queue()` handler (the **consumer**) takes envelopes from the tray in **batches**, in the background, and writes them to Neon.

What the tray promises (Cloudflare Queues docs, checked 2026-11-30):

- **At-least-once delivery.** Every envelope arrives, but in rare cases twice. So writing must be **idempotent**: doing it twice has the same effect as once. Cloudflare's own advice is a unique ID per message used as a database key.
- **Retries.** If the handler fails, the envelope comes back later (default 3 tries, up to 100, with a delay we choose).
- **Dead-letter queue (DLQ).** After the last try, the envelope moves to a side tray instead of being lost. Without a DLQ it is deleted for good.
- **Batching.** The consumer gets up to 10 envelopes at once by default (max 100), or whatever has arrived after 5 seconds.
- **Free plan:** 10,000 operations a day. A message costs about 3. A 1,000-row import is 20 messages, about 60 operations.

The general pattern: **"accept fast, work later, make every step safe to repeat."** The same pattern sits behind email sending, payment webhooks and report generation everywhere.

### The options a professional weighs

| Option | Good | Bad |
|---|---|---|
| Insert everything inside the tool call | Simplest | Times out, half-finished, retry duplicates |
| `ctx.waitUntil` (answer, keep working briefly) | No new service | No retries, no record, work lost if the Worker is evicted |
| **Cloudflare Queues** | Retries, DLQ, batches, runs in our own Worker, free tier | At-least-once, so we must design for duplicates |
| Cloudflare Workflows (step 13) | Ordered steps, waits, status built in | One job, not many independent pieces |
| Amazon SQS or similar | Industry standard | Another cloud, keys and network hop |

Pick: Queues. An import is many independent pieces (each order stands alone), which is exactly what a queue is for. A Workflow fits a job with steps in order, which is step 13.

### Choices that need Muhammad

1. **What one CSV row is.**
   - *One row = one order line, grouped by the client's own order reference (my pick).* Real exports look like this: order INV-2291 with three products is three rows. The tool keeps all rows of one order in the same envelope, so an order is never split across two messages.
   - *One row = one whole order with one product.* Simpler, but not how any real system exports orders.
2. **What stops a duplicate.**
   - *The client's order reference, unique per company (my pick).* A new column `source_ref` on orders with `UNIQUE (org_id, source_ref)`; insert does nothing if it already exists. This stops BOTH kinds of duplicate: a message delivered twice, and an admin who imports the same file twice next week.
   - *Import ID + row number only (the README's suggestion).* Stops the retry duplicate, but the same file imported twice creates every order twice.
3. **Prices.**
   - *Take the price from the CSV (my pick).* These are past sales; the price agreed then is the fact (the same reason order_items keeps its own unit_price).
   - *Use today's catalog price.* Rewrites history.
4. **Unknown customer or SKU in a row.**
   - *Fail that order with a clear reason, import the rest (my pick).* An import should not silently change the catalog or customer list.
   - *Create missing customers and products.* Convenient, but one typo creates a fake product.
5. **Who may import.**
   - *Company admins only (my pick).* Loading years of history is an onboarding act, not a daily rep task, and it makes the "demote someone mid-import" test meaningful.
   - *Any member (like create_order).*
6. **Size limit.** The CSV travels as text through the model, so it costs tokens. *1,000 rows and 100 KB per call (my pick)*; bigger files wait for MCP file uploads (noted in NOTES.md at the end).
7. **Tool names.** README: `bulk_import_orders`, `get_import_status`. *My pick: `import_orders` and `get_import_status`* (verb + object; "bulk" adds nothing). Two tools, both real user intents ("load my history", "how is it going"); no tool for queues or plumbing.

Decided by the platform or the rules, not a choice (tell me if you disagree):

- Queue names carry the step (`learn-mcp-step-12-order-imports` and `-dlq`): a queue has one consumer Worker, so a shared name would let step 13 steal step 12's work.
- Which errors retry: a database blip retries the envelope (with a growing delay); a bad row never retries, it is recorded as failed; a refused user (removed or demoted) stops the import, no retry.
- The DLQ gets a small consumer of its own that marks those rows failed ("could not be written after 5 tries"), so every import finishes.
- Every message carries the step 7 envelope (orgId, userId, requestId) and the consumer re-checks membership and role in D1 before each batch.
- Neon: one additive migration (an `imports` table, an `import_failures` table, `orders.source_ref`), on the same step-07 branch as before.

## Prompt 3: the queue settings (2026-11-30, open to change)

Two queues, both named after the step (a queue has one consumer Worker, so names can't be shared across steps). One Worker is producer and consumer.

| Setting | Value | Why | Cloudflare default |
|---|---|---|---|
| `max_batch_size` | 5 envelopes (~250 rows) | A run stays short and touches Neon a few times, not 250 | 10 (max 100) |
| `max_batch_timeout` | 2 s | Don't make a small import wait 5 s to start | 5 s (max 60) |
| `max_retries` | 5 | Covers a Neon cold start or a short outage | 3 (max 100) |
| `retry_delay` | 30 s | Gives a sleeping database time to wake; the code can wait longer on later tries | none |
| `dead_letter_queue` | `...-order-imports-dlq` | After the last try the envelope is kept, not deleted | none (deleted) |
| `max_concurrency` | 3 | One company's big import can't take every connection the companies share | scales up to 250 |

The DLQ has its own small consumer that only marks those rows failed, so every import ends with a status.

### Design rules added after a check against the Cloudflare docs (2026-11-30)

- **Count by recounting, never by adding.** `get_import_status` counts rows from the outcome table each time. If the consumer did `done = done + 50`, an envelope delivered twice would count twice.
- **Acknowledge each envelope once it is saved.** `msg.ack()` per message. A crash later in the batch then replays only the unsaved envelopes, not the whole batch.
- **create_order's 10-minute duplicate check is not the import's guard.** It compares customer, date and lines inside a short window. An import needs a permanent key (the client's order reference, pick 2) that holds a week later too.
- **The DLQ gets its own consumer.** Unread DLQ messages are deleted after 4 days (already in the config).
