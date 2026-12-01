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
