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

## Round 2 (2026-11-30, after Muhammad said "I am lost")

Restarted with one picture: the tool is a waiter pinning tickets on a rail (the queue), the background consumer is the cook.

**Q: If a ticket can arrive twice, how does the cook know it was already cooked?**
Muhammad: "the cook will point to that order already served."
Right. Two refinements: (1) the ticket must carry a number (the order reference) or two identical-looking orders can't be told apart; (2) check and serve must be one move, done by the database (a UNIQUE key, insert does nothing on conflict), or two cooks both look, both see "not served" and both cook.

**Q (Muhammad): Is the queue a separate worker running 24/7?**
No. The queue is storage run by Cloudflare (like D1 or KV). The consumer is our same Worker, entered through a second door, `queue()`, next to `/mcp`. Cloudflare wakes it only when messages wait, hands it a batch, and it sleeps again. Empty queue: nothing runs, nothing billed. Same idea as step 11's alarm.

Baseline committed 60c3cde (his "commit").

**Pick 2 (duplicate key): the client order reference, UNIQUE (org_id, source_ref).** Muhammad: "your pick makes sense" (reason asked). Next: pick 1, row shape.

**Pick 1 (row shape): one row per order line, grouped by order_ref; an order is never split across envelopes.** Muhammad: "it is illogical to force one item per order, that would kill the purpose of importing for convenience." (First explanation was too dense; re-explained with the oil/tea split example.) Next: pick 3, price.

**Pick 3 (price): the price in the file, the one agreed at the time.** Muhammad: "past price that was agreed on."

**Q (Muhammad): why can the tool answer straight away if nothing is in the database yet?**
Because it promises something else: "your order is in", not "your food is served". Before answering it (1) checks the file (header, size; a bad file is refused there), (2) saves one `imports` row in Neon (in progress), (3) puts the envelopes on the queue; once Cloudflare accepts them they are delivered, retried or set aside in the DLQ, never silently lost. The reply says "accepted, nothing written yet, ask for status". `get_import_status` reports what actually happened. Pattern: **accept, then report**.

Next: pick 4, unknown customer or SKU.

**Pick 4 (unknown customer or SKU): fail that order with its reason, import the rest; never create customers or products.** Muhammad: "first one". Next: pick 5, who may import.

**Pick 5 (who may import): company admins only.** Muhammad: "admin". Makes the demotion-mid-import test meaningful. Next: picks 6 (size) and 7 (names).

**Pick 6 (size): 1,000 rows or 100 KB, whichever comes first.** Muhammad picked it.

**Q (Muhammad): why files, when we were just taking orders before?**
Two moments in a customer's life. Every day: one new order at a time (create_order, the draft). Day one: years of history from their old system, which arrives as an export file, because that's what every old system can produce. Without history, summaries, the monthly review and playbook targets are empty for a new customer. Our own Alpha and Indus history came from `db:seed`, a script on our machine; a real customer can't run it, so `import_orders` is the self-serve version. After import, they are ordinary orders.

**Pick 7 (names): keep the README's `bulk_import_orders` and `get_import_status`.** Muhammad: "match readme" (my lean was `import_orders` for consistency; his reason: frictionless grading, and "bulk" separates it from create_order for the model).

### Decisions (prompt 2 closed)

| # | Decision | Pick |
|---|---|---|
| 1 | Row shape | One row per order line, grouped by order_ref; an order is never split across envelopes |
| 2 | Duplicate key | Client order reference, `UNIQUE (org_id, source_ref)`, insert does nothing on conflict |
| 3 | Price | The price in the file |
| 4 | Unknown customer or SKU | That order fails with its reason; the rest import; nothing is created |
| 5 | Who may import | Company admins only, re-checked before every envelope |
| 6 | Size | 1,000 rows or 100 KB per call |
| 7 | Names | `bulk_import_orders`, `get_import_status` |

### The build, in order

- **Prompt 3 (queues):** done mechanically; settings table above.
- **Neon migration 0011 (additive):** `orders.source_ref` (nullable, unique per company), `imports` (id, org, started_by, status, totals, reason), `import_failures` (import, order_ref, row numbers, reason), all with org_id and row-level security like every business table.
- **Prompt 4, `bulk_import_orders`:** admin check, parse and check the CSV, group rows by order_ref, save the `imports` row, send envelopes of up to 50 rows (whole orders only) with the tenant envelope, reply with the import ID. Counted by the step 11 write limit.
- **Prompt 5, the consumer `queue()`:** per envelope: re-check membership and admin role in D1 (refused = mark the import refused, stop); insert each order in its own transaction through the tenant router with `ON CONFLICT (org_id, source_ref) DO NOTHING`; record failed orders; `msg.ack()` once saved; a database error retries with a growing delay. DLQ consumer marks leftovers failed.
- **Prompt 6, `get_import_status`:** counts recomputed from rows, failures summarised (top reasons, first few examples), finished yes or no; only this company's imports.
- **Tests:** retry delivers the same envelope twice = no duplicate; same file imported twice = no duplicate; removed and demoted admin mid-import = remaining envelopes refused; another company's import ID = not found; split-order guard.

### Teach-back (prompt 2)

**Q1: an admin is demoted while envelope 8 of 20 is cooking. What happens to 9 to 20?**
Muhammad: "process as he was admin when allowed, or else pause them."
Correction: "admin when he started" is a fact from the past; the company may have demoted him precisely to stop him. Pause has nothing to wait for (free-plan retention is 24 hours) and leaves work in limbo. Rule: **stop**. 9 to 20 refused, nothing written; 1 to 8 stay (each order whole); status names the reason; a current admin re-runs the same file and the order-number key skips what is already saved.

**Q (Muhammad): who is the cook, and is it responsible?**
The cook is `queue()` in our own Worker. It is responsible because it acts later and alone: the tool's check describes the moment of the click. Warehouse picture: a PO signed Monday by a manager fired Tuesday must not ship Wednesday. General rule for all background work: check authority right before each consequential action.

## Prompt 4: bulk_import_orders (2026-11-30)

Built: admin check, file checks (refuse the whole call), row checks (fail only that order, with row numbers), whole-order envelopes of at most 50 rows, record the import BEFORE queueing, stop the import with a reason if the queue refuses.

**Q1: why does a missing column refuse the file, but a bad date fail one order?**
Muhammad: "that is corrupt data, user needs to fix first."
Sharper: refuse at the level where the damage is. A missing column breaks every row (without order_ref we can't even group them); a bad date breaks one order's data, so the other rows still import.

**Q2: what if we queued first and the cook ran before the import row existed?**
Muhammad: "not sure."
The cook finds no import 7. Either it retries (wasted tries, failure-looking logs) or drops the envelope (orders silently never arrive, the import shows "2 of 3 done" forever). Pattern: write down that the job exists before handing it off.

## Prompt 5: the consumer (2026-11-30)

Debugging note (saw, guessed, checked, cause): to prove the authority tests really guard something, I switched the re-check off and expected the demotion test to fail. It still passed. Guess: something else was refusing. Check: my "switch off" edit, `false && !now.ok ? A : B`, only disabled the membership half; JavaScript read it as `(false) ? A : (role check)`, so the demotion check was still on. Cause: operator precedence in my test edit, not the code. With the whole check replaced by "no problem", 3 tests fail, as they should.

A second check: removing both the `ON CONFLICT` target and the "already done" skip still kept every duplicate test green, because the UNIQUE key on (org_id, source_ref) refuses the second insert by itself. That is the point of pick 2: the last line of defence is the database, not our code.

## Prompt 6: get_import_status (2026-11-30)

Answered by Claude at Muhammad's request:
1. Why does another admin of the same company get "no import 7"? The README scopes status to the user's own imports, and the reply uses the same words for "doesn't exist", "someone else's" and "another company's", so it never confirms an import exists. The orders themselves are ordinary orders any member can list; what is private is the import job (its file rows and error reasons), which belongs to whoever ran it.
2. Why group failures into kinds? A 1,000-row file with a wrong SKU column could fail 1,000 orders; 1,000 lines would flood the model's context. Kinds tell the admin what to fix ("unknown SKU 40"), and 10 examples with row numbers show where.

## Debugging: CI failed after the status tool (2026-11-30)

- **Saw:** GitHub Actions failed on 8eddc60, while all 240 tests passed on the laptop. The failing check: the failure kinds came back as [unknown customer, unknown SKU] instead of [unknown SKU, unknown customer].
- **Guessed:** both kinds had 1 order, so the tie was broken by name, and the two Postgres servers sort text differently.
- **Checked:** the laptop's test database uses the "C" collation (byte order: capital S before small c); the CI image uses en_US (dictionary order: customer before SKU). In psql: `'unknown SKU' < 'unknown customer'` is true under "C" and false under "en_US".
- **Cause and fix:** ordering by text in SQL depends on the server's locale. The tie is now broken in TypeScript, which sorts the same everywhere.
- Lesson: a test that passes on one machine and fails on another usually means the code depends on something about the machine (time zone, locale, file order) that it never said out loud.
