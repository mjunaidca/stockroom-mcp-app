# Step 15 discussion

Muhammad's questions, the decisions and why, in order.

## Before the plan: what the official sources say (2026-12-01)

- **Spec.** Events is the extension `io.modelcontextprotocol/events` ([overview](https://modelcontextprotocol.io/extensions/events/overview), spec in [ext-events](https://github.com/modelcontextprotocol/ext-events), `specification/beta/events/events.mdx`, SEP-3415 Final). Beta. Needs protocol revision 2026-07-28. The server announces it in `server/discover` (`capabilities.extensions["io.modelcontextprotocol/events"]`); a client says per request that it understands it.
- **Listing.** `events/list` returns each event type: `name`, `description`, `delivery` (some of `poll`, `push`, `webhook`), `inputSchema` (the subscription's arguments) and `payloadSchema` (the shape of `data`).
- **One event** (`EventOccurrence`): `eventId` (stable, used to ignore duplicates within a subscription), `name`, `timestamp`, `data`, and a `cursor` (a bookmark).
- **Three ways to deliver:**
  - **Poll** (`events/poll`): the client asks "anything since this cursor?" and gets `events`, a new `cursor`, `hasMore` and `nextPollMs`. The server keeps no per-client state. Cursor `null` means "start from now".
  - **Push** (`events/stream`): one long request per subscription that stays open as a stream; the server sends `notifications/events/event` as things happen, plus heartbeats.
  - **Webhook** (`events/subscribe`): the client gives an `https` URL and a secret (`whsec_...`); the server POSTs each event there, signed (Standard Webhooks: `webhook-id`, `webhook-timestamp`, `webhook-signature` = HMAC-SHA256), retries a few times, and the subscription expires unless renewed before `refreshBefore`. The receiving URL must be verified first (a challenge handshake), and the server must guard against being pointed at internal addresses (SSRF).
- **Rules that matter for us:** authorization is checked when subscribing, when delivering and when acting ("receiving an event does not authorize the agent to act"); payloads are untrusted data and should carry as little personal data as possible; no exactly-once delivery, so duplicates are expected and `eventId` is how a client ignores them.
- **Client support** (matrix, 2026-12-01): Claude (web, Desktop, Code) none listed; ChatGPT partial, webhook only; MCP Inspector none. Step 14 showed live Claude traffic can differ from the matrix, so we log what each client declares before believing it.
- **SDK.** `@modelcontextprotocol/server` 2.4.0 has no Events helper. Like Tasks in step 14, we register the `events/*` methods by hand.

## Prompt 2: the plan (2026-12-01)

**The problem.** Ayesha manages sales at Alpha Traders. She wants to know when a new order lands and when the month's sales pass the company's target. Today the AI only knows when she asks, so she asks "any new orders?" again and again, or forgets and misses the moment. Every one of those questions costs a tool call and tokens, and most of them answer "nothing new".

**The idea.** A doorbell instead of checking the door every hour. The server writes down each meaningful thing that happens (an event) and tells whoever subscribed. The three delivery modes are three ways to hear the doorbell: poll = check the mailbox with a bookmark so you only read new letters; push = stay on the phone and hear it as it happens; webhook = give us your address and we post a sealed letter.

**The two events.**

| Event | When | Payload (`data`) |
|---|---|---|
| `order.created` | an order is recorded by a person (`create_order`, `submit_order_draft`, the order form). Not for bulk imports: those are past orders, and 500 "new order" bells for last year's history would be noise | `order_number`, `order_date`, `customer` (the business name, never email or phone), `total`, `currency` |
| `sales.threshold_reached` | the month's sales first reach the company's target | `month`, `total`, `threshold`, `currency` |

Small on purpose: IDs and numbers the model can act on ("open SO-1180", "start the month's report"), never the full record. The model fetches details through the normal tools, which check permissions again.

**The flow.**

1. `create_order` saves the order, and **in the same database transaction** writes an `order.created` row to an `events` table (same company, row-level security). In that transaction it also adds up the month: if the total has just reached the target, it writes `sales.threshold_reached` too, with a unique key per company and month, so it can happen only once a month even if two orders cross it at the same moment.
2. After the transaction commits, the tool sends one small message to a new queue (`stockroom-mcp-events`) and returns. The tool never waits for any client.
3. The queue consumer delivers to webhook subscribers in **that company only**, re-checking each subscriber is still a member before sending. Slow or failing receivers are retried by the queue, never by the tool.
4. Poll reads the `events` table from the client's cursor. `list_recent_events` (the fallback tool for clients without Events) reads the same table.

**The pattern: a transactional outbox.** The fact ("an order exists") and its announcement ("an order was created") are written together or not at all. Without it, the order could save and the announcement get lost (a crash between the two), or an announcement could go out for an order that rolled back. Delivery happens afterwards, from the saved announcement, as many times as needed.

**Duplicates.** Every event gets one `eventId` when it is written. Every delivery of it (a retry, a second poll from an old cursor) carries the same ID, so a client that sees it twice ignores the copy. Webhooks also carry it as `webhook-id`.

**Tenancy.** The company comes from the verified token, as always. Events rows carry `org_id` under forced row-level security, so a poll from Indus physically can't read Alpha's rows. Subscriptions are bound to the user and company that made them. Delivery re-checks membership, because the user may have been removed since they subscribed.

### Decisions (my pick first)

1. **Where events are kept.** (a) **A Neon `events` table, written in the order's transaction** (my pick: the outbox above; row-level security already guards it; poll and the fallback tool read one place). (b) A company Durable Object holding recent events (fast, but a second store to keep consistent with Neon, and an order could save without its event). (c) KV (eventually consistent: a poll right after an order might not see it).
2. **Which delivery modes to build.** (a) **Poll and webhook now, push documented** (my pick: poll fits a stateless Worker exactly and is how we test; webhook is the only mode any listed client claims, ChatGPT). Push needs one long open stream per subscriber, which on Workers means a Durable Object holding connections, and no client we target uses it. (b) All three. (c) Poll only plus the fallback tool.
3. **Where subscriptions live.** (a) **A Neon `event_subscriptions` table under row-level security** (my pick: delivery asks "who in company X subscribed to `order.created`?", which is one query here). (b) The step's suggestion: each user's `UserState` Durable Object, plus an index by company, because a per-user object can't be searched (two stores to keep in step). Poll needs no stored subscription at all; this is only for webhooks.
4. **The threshold.** (a) **Reuse the company's `monthly_revenue_target` from its playbook** (step 10), one event the first time a month reaches it (my pick: the company already sets this number; no new setting). (b) A new setting with several levels (50%, 80%, 100%), more events and more configuration.

**Picks (2026-12-01, 02:27 UTC):** Muhammad said "build it all" before going to sleep, so I took my own picks: 1a (Neon outbox table), 2a (poll and webhook, push documented), 3a (Neon subscriptions table), 4a (playbook target, once a month). He reviews them in the morning summary.

### Not decided yet (later prompts)

- How a webhook secret is stored (plain in the row vs encrypted with a Worker secret), in prompt 4.
- How long events are kept (30 days is the working number) and who cleans them up.
- How to test webhooks live (a small receiver), in prompt 6.

## Prompts 3 and 4: what was built, and the choices made on the way (2026-12-01, my calls)

- **Event IDs and cursors.** `eventId` is `evt_<uuid>`, fixed when the row is written; every delivery of the event carries it. The cursor is the company's event sequence number, wrapped as `c1.<seq>` so clients treat it as opaque. A cursor we never issued resets to "now" with `truncated: true`, which is the spec's way of saying "you may have missed something", never an error.
- **One writer at a time per company.** Two orders could otherwise take seq 41 and 42 and commit 42 first; a poll in between would move past 41 and never see it. A per-company transaction lock makes seq order equal commit order.
- **The threshold once a month** is enforced by the database: `once_key = 'threshold:2026-11'` is unique per company, so two orders crossing at the same moment still make one event.
- **Webhook secret storage** (the open question from the plan): encrypted with AES-GCM under a key derived (HKDF, its own label) from the Worker's existing secret. A copy of the table alone can't forge letters to the client, and there is no new secret to manage. The other options were storing it as sent (simplest, but a database leak lets anyone sign "Stockroom" letters) or a new Worker secret (cleanest separation, one more thing to rotate).
- **Webhook safety:** https only, a public host name (no IP, localhost or internal names, no user:password), no redirects followed, 10-second timeout; the URL must answer a signed one-time challenge before it is stored; each delivery is signed (Standard Webhooks) with the event ID as `webhook-id`.
- **Fan-out through the queue.** The tool sends ONE message after its commit. The consumer turns it into one message per subscriber, so a receiver that is down is retried on its own (60, 120, 180, 240 s, then the dead-letter queue) without delaying the others. `410 Gone` removes the subscription; `413` is not retried.
- **Authority at delivery time.** Each delivery re-checks that the subscriber is still a member of the company (D1, fresh). If not, the subscription is deleted and nothing is sent.
- **Push** (`events/stream`) answers with the spec's Unsupported error (-32026), naming push, instead of "method not found", so a client knows it is a choice, not a bug.
- **What is not covered:** if the queue itself is down at the moment of an order, the order and its events are still saved (poll and `list_recent_events` see them) but the webhook letters for those events are never sent. A small scheduled sweep of "events with no fan-out" would close this gap; it is noted for step 17 (observability).

## Prompt 5: from an event to an action (2026-12-01)

An event is only useful if it leads somewhere. Each event now suggests one next call, built by our code from the payload's own fields (`nextAction` in `src/events.ts`):

| Event | Suggested call | What the user sees |
|---|---|---|
| `order.created` | `list_orders` with that customer and day | the OrdersTable widget with the new order |
| `sales.threshold_reached` | `start_sales_report` with `year_ending` = the month | a report run: a task in clients that speak Tasks, the TaskStatus widget, then an admin's approval before anything is published |

**Example flow.** Ayesha records an order that takes November past Alpha's target. Two events are written with the order. Later the model checks `list_recent_events` (or a webhook receiver gets the letters), sees "November reached the target", and offers: "November passed your target. Shall I build the year-to-November sales report?". On yes it calls `start_sales_report` with `year_ending: "2026-11"` exactly as suggested.

**The rule that keeps this safe:** a suggestion is not a permission. The tool it names checks the caller again (a member can start a report; only an admin can publish it). The test `test/event-flow.test.ts` follows both suggestions exactly as written and checks that a member following the threshold suggestion still can't approve the report.

## Codex review (2026-12-01, review only, `codex exec -s read-only`, model gpt-5.6-sol)

Verdict: no cross-tenant leak found (RLS, tenant envelope, membership re-check, secret sealing and signing all pass). Seven findings; what we did with each:

| # | Finding | What we did |
|---|---|---|
| 1 | Webhook letters carried a per-event cursor that is unsafe to store (event 42 can arrive while 41 is still retried), and `events/subscribe` ignored the cursor the client sent | **Fixed:** letters carry `cursor: null`; subscribe answers a cursor behind "now" with `truncated: true` (we don't replay webhooks; catch up with `events/poll`). Test added |
| 2 | An empty poll could skip an event that committed between "read events" and "read head" (two statements, two snapshots) | **Fixed:** the head is read ONCE first, and the poll reads only up to it. Not covered by a deterministic test (it needs two connections racing); the fix is in the order of the reads |
| 3 | The outbox doesn't guarantee webhook dispatch: if the queue send fails after the commit, the letters are never sent | **Deferred, documented** (already in the plan's "not covered"): needs a "dispatched" mark and a scheduled sweep; a step 17 item. Poll and `list_recent_events` still see every event |
| 4 | SSRF: `https://localhost./x` passed the name check; DNS could point a public name at a private address | **Fixed** the trailing dot (test added). The DNS part is not fixable from a Worker (fetch can't pin an address); Cloudflare's network refuses private addresses from Workers. Noted for step 16 |
| 5 | `maxAgeMs` skipped old events without saying so | **Fixed:** `truncated: true` when it skips. Test added |
| 6 | `webhook-id` equalled the event ID, so two subscriptions got letters with the same ID | **Fixed:** `webhook-id` is per (subscription, event), stable across retries; `eventId` stays in the body. Test added |
| 7 | A subscription whose letters were given up on still reported `active: true` | **Fixed:** `active` is false once deliveries have failed for longer than the retry window (15 minutes) |

## Live test teach-back (2026-12-01)

- **Q: Claude doesn't support Events, so how did it see both events?** His answer: "we read events manually and we store events in the db". Right. The events are saved in Neon (the outbox) whether or not anyone listens, and `list_recent_events` is an ordinary tool, which every client can call. The model *pulls* them when asked; nothing is *pushed* to it. Saving and delivering are separate, so adding a delivery mode later (poll, webhook, push) needs no change to how events are saved.
- **Q: Two orders cross the target at the same moment; why only one `sales.threshold_reached`?** His answer: "that one event can [be] lost [or] both". Not quite: nothing is lost. Both orders are saved and both get their `order.created`. Each order also tries to write the threshold event with the key `threshold:2026-12`, and the database allows that key only once per company (`UNIQUE (org_id, once_key)`), so the second write quietly does nothing (`ON CONFLICT DO NOTHING`). The database keeps the rule, not our code, so it holds even when two Workers run at the same instant. Test: "two orders crossing the target together write ONE threshold event".
