# Step 11 discussion

Questions, answers and decisions, in order. Claude writes this file; Muhammad's own words go in NOTES.md under "In my words".

## Prompt 2: the plan (2026-11-30)

### The problem in plain words

Two things break today.

1. **A rep can't build an order over several messages.** "Add 10 cans of OIL-CAN-5 for Khyber Traders." Later: "and 4 boxes of SPC-HLD-200." Later: "ok, submit." Our server forgets everything between calls (lesson 17.4: the next call may land on a different copy of the Worker). The only memory is the chat itself, so the model must re-collect every line from the conversation at the end, and a long chat, a new chat or switching from phone to laptop loses it. Who it hurts: the rep, who re-types the order or records a wrong one.
2. **Nothing stops a runaway script.** Stockroom's customer had a script that called the write tools in a loop. Today it could create hundreds of orders a minute. Who it hurts: that company's data (junk orders), Neon (load and cost), and every other company sharing the database.

**Solved when:** a draft built in three messages is still there in the fourth (even in a new chat), `submit_draft` turns it into one order in Neon, and the 21st write call in any 60 seconds gets a clear "try again in N seconds" error, with a test proving two users (even with the same user ID in different companies) never share a draft or a count.

### Where state is allowed (the rule from the book)

| State | Lives in | Why |
| --- | --- | --- |
| Orders, customers, products | Neon | Business records, the source of truth, under row-level security |
| Company settings | Neon, cached in KV | Read on most calls, a minute stale is fine |
| A draft order, a write counter | **Durable Object (new)** | Per person, short-lived, must be exact right now |
| Anything in a variable in the Worker | Nowhere | The next call may be a different copy |

### Durable Objects in plain words (Cloudflare docs, checked 2026-11-30)

- **Naming.** You ask for an object by a name: `env.USER_STATE.getByName("org:alpha:user:u1")`. The same name always reaches the same object, anywhere in the world. A different name is a different object with its own storage. Getting the stub creates nothing; the object wakes when you first call a method on it.
- **Storage.** Each object has its own private SQLite database (the "SQLite-backed" kind, required on the free plan and recommended for every new class). We use its simple key-value calls: `storage.get("draft")`, `storage.put("draft", ...)`.
- **Consistency.** One object runs in one place, and it handles one thing at a time while it touches storage (Cloudflare calls these input and output gates). So when two calls arrive together, the second sees what the first wrote. That is the property KV can't give (KV may be up to a minute stale) and that a counter needs.
- **Alarms.** An object can set one timer for itself: `storage.setAlarm(time)`. When the time comes, Cloudflare wakes the object and calls its `alarm()` method, even if nobody has called it for days.
- **When nobody calls.** After a short idle time the object is taken out of memory. Its storage stays. The next call (or its alarm) starts it again and it reads its storage back. So the object itself must also keep nothing important in variables, only in storage. If storage is emptied with `deleteAll()`, the object stops existing and costs nothing.

### The example from our app

Muhammad, as Alpha's rep, in Claude:

1. "Start an order for Khyber Traders: 10 x OIL-CAN-5." → `add_to_draft` → the server asks for the object named `org:vKGb…:user:<his id>` and stores `{ customer, lines: [OIL-CAN-5 x 10], updatedAt }`.
2. An hour later, new chat: "add 4 x SPC-HLD-200 to my draft." → same name, same object, so the line is added to the same draft.
3. "Show me my draft." → `view_draft` prices it from Neon today.
4. "Submit it." → `submit_draft` calls the existing `createOrder` (same transaction, same duplicate guard), and only after Neon says saved does it clear the draft.

Indus's rep with the same user ID (impossible in practice, but a test forces it) asks for `org:X3dn…:user:<same id>`: a different name, so a different object. The company is in the name, which comes from the verified token, never from tool input.

### Stateless handler, stateful objects (vs the old McpAgent)

- **Old pattern (McpAgent, deprecated):** one Durable Object per MCP *session*. The protocol connection itself lived in the object. The 2026-07-28 spec removed protocol sessions, and state tied to one connection dies with it: open a new chat and your draft is gone.
- **Our pattern:** `createMcpHandler` stays stateless, created once, nothing kept between requests. The Durable Object holds *application* state behind the *verified user*, not the connection. Any chat, any client, any copy of the Worker reaches the same draft. Cloudflare's handler docs recommend exactly this.

### Choices (my pick first, then wait for yours plus one reason)

**A. The step-09 order form already "drafts" an order. How do the two fit?**
- **A2 (my pick): keep them separate, route by intent.** `prepare_order` = "show me a form now" (one screen, nothing saved); the new draft tools = "I'm building this over several messages" (saved). Descriptions say which is which. Clear for the model, small change, and we re-check routing in the live test like step 09.
- A1: one draft, two surfaces: the form opens pre-filled from the saved draft and its Record button submits the draft. Cleaner idea, but the form must then write back to the object, which roughly doubles prompt 4.
- Cost of A2: two ways to start an order. Cost of A1: more code and a widget change this step is not about.

**B. How the object stores things.**
- **B1 (my pick): two keys in the object's storage**, `draft` and `writes` (the times of recent writes). Two small values, no queries needed.
- B2: SQL tables inside the object. Worth it when you query many rows; we have one draft and at most 20 timestamps.

**C. How to count "20 writes a minute".**
- **C1 (my pick): sliding log.** Keep the times of the last 20 writes. A new write is allowed if fewer than 20 happened in the last 60 seconds. Exact, tiny (20 numbers), and it tells the model exactly when to retry (when the oldest one turns 60 seconds old).
- C2: fixed window (count per clock minute). Simplest, but 20 at 10:00:59 plus 20 at 10:01:00 = 40 in two seconds.
- C3: token bucket (refills steadily, allows short bursts). What Stripe and most public APIs use for big limits; more to explain, no gain at 20 a minute.
- C4: Cloudflare's rate-limiting binding. No code to write, but its own docs say it is approximate and per location, and the ask says *exact*. Good for shielding a login page, wrong for this.

**D. What counts as a write.**
- **D1 (my pick): every tool that changes something** (every tool not marked read-only, including the draft tools), and every attempt counts, even one that fails validation, because a hammering script mostly sends bad calls. One rule from the annotations, enforced by one wrapper, and a test that fails if a new write tool skips it.
- D2: only tools that write to Neon. Fewer counted calls, but a script hammering `add_to_draft` still costs us, and someone must keep a list.

**E. Prices in the draft.**
- **E1 (my pick): store SKU and quantity only; price at view and submit time** with today's list price, exactly as `create_order` does. A draft is not a quote.
- E2: freeze the price when the line is added. That is a quote feature with an expiry and approval rules; not asked for.

Fixed, not choices: one draft per user; up to 25 lines (same as `create_order`); the alarm fires 24 hours after the last change, each change pushes it back, and when it fires on a draft untouched for 24 hours the object empties itself with `deleteAll()` (with our compatibility date that also removes the alarm).

### No Neon migration this step

Drafts and counters live in the object, so step 11 adds nothing to Neon and cannot affect steps 07 to 10 that share it.

## Prompt 2, round 2: Muhammad's questions (2026-11-30)

Baseline committed as 8d7999f. His "Done when": *StockRoom MCP is now stateful for each user using Durable Objects. It will make the work resumable and apply limits.* Suggested additions: resumable across chats and clients; an exact per-user write limit that says when to retry; drafts cleaned up after 24 hours; never shared across users or companies; works in Claude and ChatGPT.

### Label clash fixed

My first plan named the choices A to E with options "1" and "2", so "D1" read like Cloudflare's D1 database. It was not: it meant "option 1 of choice D". E1/E2 were also my labels (the README leaves pricing open). From here the choices have names, not letters.

### What a draft is

An order that is not recorded yet: a customer plus lines (SKU, quantity), owned by one rep, editable, invisible to reports, and recorded as one real order only when the rep says submit. Paper version: the order pad a rep fills in during a visit, before handing it to the office.

### Where the app is today

- 20 tools. Orders are written only by `create_order` (one transaction, today's list price, a 10-minute duplicate guard).
- Step 09's `prepare_order` shows a form, pre-filled, that lives only in that one chat screen. Nothing is saved; close the chat and it's gone.
- No limit on any tool. Each call is checked for who you are (token, membership, role), never for how often.
- Nothing is kept between calls except in Neon (business data), KV (settings cache) and D1 (auth).

### Is the per-user name safe if two users share a username?

The name uses the user's ID, not the username or email. Better Auth gives every account a random 32-character ID that is unique across the whole system (Alpha's admin is a different ID from every other "Muhammad"). We add the company ID too: `org:<orgId>:user:<userId>`. The test with the same user ID in two companies is belt and braces: if a future sign-in source (enterprise SSO, step 4's plugin) ever produced the same ID in two companies, they still get different objects.

### Agents are not humans: the counting design, revisited

His point: "per clock minute" fits people; agents call differently. Right. A model can fire five `add_to_draft` calls in one second, then nothing for a minute. So the design must allow a short burst, keep the minute's total at 20, and tell the agent a short, exact wait.

| Design | Burst allowed | Worst case in any 60 s | Wait after a burst | Stored |
| --- | --- | --- | --- | --- |
| Fixed clock minute | 20 | 40 (across the boundary) | Until the next minute | 2 numbers |
| Sliding log, 20 per 60 s | 20 | 20 | Up to 60 s | Up to 20 times |
| Token bucket, 20, refill 1 per 3 s | 20 | 40 | 3 s | 2 numbers |
| **Token bucket, 10, refill 1 per 6 s** | **10** | **20** | **6 s** | **2 numbers** |
| Cloudflare rate-limit binding | n/a | Above 20 (approximate, per location) | n/a | Nothing |

The last bucket keeps "at most 20 in any minute" exactly (10 saved up + 10 refilled in 60 s), allows a burst of 10, and the longest wait is 6 seconds, which a model can honour by simply retrying. New pick: that bucket. Sliding log stays the honest runner-up (also exact, but a burst can earn a 60-second wait).

### What Durable Objects can do, and the trade-off of each

| Feature | What it gives | Cost or limit | Used here |
| --- | --- | --- | --- |
| Named objects (`getByName`) | Same name, same object, anywhere | The name design is your security boundary | Yes, `org:<orgId>:user:<userId>` |
| Random objects (`newUniqueId`) | A fresh object nobody can guess | You must store the ID somewhere to find it again | No |
| One request at a time (input/output gates) | Read, check, write without locks | One object handles roughly 1,000 simple requests a second; a "hot" object queues | Yes, the counter |
| Key-value storage API | `get`/`put` of small values | No queries | Yes, two keys |
| SQL storage API | Tables, indexes, queries inside the object | More to write and migrate | No (one draft, two numbers) |
| Alarms | Wake me at time T, even with no traffic | One alarm per object; each `setAlarm` replaces the last | Yes, 24 h clean-up |
| RPC methods | Call `stub.addLine(...)` like a function, typed | Arguments must be serialisable | Yes |
| WebSockets with hibernation | Live push to a browser, no cost while idle | Not for MCP over HTTP | No (step 15 events may) |
| Location hints, jurisdiction (EU) | Put the object near users or inside the EU | Fixed at creation | No |
| Point-in-time recovery | Restore an object's storage to any time in 30 days | SQLite-backed only | Free, unused |

Granularity, the real business decision:

| One object per | Good for | Problem |
| --- | --- | --- |
| **User (pick)** | A rep's own draft and own limit | A manager can't see a rep's draft |
| Company | Shared cart, a company-wide quota (step 20 billing) | Every rep queues behind one object; one rep's script blocks the whole company |
| Draft | Several drafts per rep at once | Must list and find drafts; no single place for the user's limit |
| One for everyone | Nothing | One queue for the planet |

Per user now; a per-company object is the natural home for step 20's plan quota.

### The KV, D1 and Redis comparison he brought (kept, with two corrections)

The comparison he pasted is right on the main point: KV isn't slow to read, it is slow to agree with itself (up to about 60 s), and has no atomic increment, so two calls can both read 19 and both pass. D1 is consistent but one shared primary for every user, needs careful SQL to avoid the same race, and has no timer. Durable Objects give one owner per name, one request at a time, storage next to the code, and alarms. Off Cloudflare: Redis/Valkey (Upstash for serverless), Postgres with an atomic `INSERT ... ON CONFLICT DO UPDATE ... RETURNING`, DynamoDB conditional updates with TTL, or an actor framework (Orleans, Dapr Actors, Akka/Pekko, Rivet, Azure Durable Entities).

Corrections: (1) `INCR` + `EXPIRE` in Redis is the fixed clock-minute design, with the same 40-across-the-boundary flaw; use a sliding window or token bucket script. (2) Today the docs use `getByName(name)`; `idFromName` + `get` still works and is the older two-step form.

### Picks (2026-11-30, Muhammad)

1. Granularity: per user ("per user is logical, company is weird").
2. Counting: token bucket, 10 burst, refill 1 per 6 s ("ok").
3. Form vs draft: explained again with an example; waiting.
4. What counts: every tool that changes something, failed attempts included ("yes").
Done when: updated in NOTES.md with the suggested additions, at his request.

## Prompt 3 questions (2026-11-30)

**His question: is the token the name?** No. The name is built from the company and user IDs read out of the verified token, after `resolveTenant` re-checks membership in D1. The token string itself expires within an hour and is replaced; using it as the name would give a new, empty object every hour. The IDs are stable for that person, which is what makes the draft resumable.

**Q1: an optional `user_id` input "so admins can see a rep's draft".** His answer: never take a user ID from a tool, it can be wrongly invented. Right, and also: it can be planted on purpose (prompt injection), and even a correct one is unverified. Instead: a separate admin-only tool (role from ctx) that takes the rep's email, looks them up inside the caller's own company (company from ctx), then builds the name.

**Q2: why `userState(ctx)` and not `(orgId, userId)` strings.** His answer: "ctx context". Correct but thin: a ctx exists only after verification, so the type system refuses unverified data; strings could come from anywhere and look the same. Pattern: make the wrong thing impossible to write rather than checking for it later.

## Prompt 4 questions (2026-11-30)

- **Q1, why price at view/submit time.** His answer: "price can change". Completed: create_order always charges today's price, so a stored price would make view_draft's total differ from the recorded order (rep quotes a wrong number), or, if charged, sell below today's price. Draft and ledger would disagree.
- **Q2, clearing before Neon.** His answer: "we lose it". Completed: the rep loses the draft and gets no order, so "try again" has nothing to submit; they rebuild from memory. Hence save first, clear second.
- **His challenge: too many tools?** Measured: 23 tools, tools/list ~45,500 characters (~11k tokens, sent every request); the 4 draft tools are 6,643 (add 2,600, view 1,568, clear 676, submit 1,794), about 15%. Options: keep 4 and trim (pick: clear_draft is destructive, add_to_draft is not; merging would mark every add destructive and may trigger confirmations); 3 tools with edit_draft incl. discard; 1 tool with an action enum (anti-pattern: one set of hints for a view and a real order). Bigger lever: drop step-05 teaching tools (describe_schema, compare_designs) before the capstone. Waiting for his pick.
- **His follow-up: "draft of what?" and "a new Durable Object use = more tools?"** Renamed to `add_to_order_draft`, `view_order_draft`, `clear_order_draft`, `submit_order_draft` (verb + object, like `create_order`), and trimmed (4 tools kept, my pick, not contradicted): draft tools 6,643 -> 5,449 characters, whole list 45,547 -> 44,371. Answer: tools follow what the user wants to do, not where data is stored. The Durable Object is storage behind tools; prompt 5's rate limit uses the same object and adds zero tools. A new per-user thing adds keys to UserState, and a tool only if the user acts on it directly.

## Prompt 5: the write limit (2026-11-30)

- **One wrapper, not ten checks.** `limitWrites` replaces `server.registerTool` for this request's server before any tool is registered, and wraps every tool not marked read-only. A guard test lists every write tool and fails when a new one is not limited.
- **Deviation from the pick "failed attempts count too":** input that fails a tool's schema is refused by the SDK before our handler runs, so it is not counted. It costs almost nothing and never reaches Neon or the object; counting it would mean parsing JSON-RPC ourselves before the SDK.
- **Choice made (reversible): fail closed.** If the object can't be reached, writes are refused with "try again in a moment". A limiter that turns itself off when its store hiccups is exactly when a script gets through. The other option, fail open, keeps reps working through an outage but leaves the door open.
- **Debugging story.** Saw: 6 older tests failed after wiring the limit in. Guessed: they make more than 10 changes within milliseconds. Checked: the failures were the later writes in draft and company tests, with the 429 text. Cause: our own test suite behaves like a runaway script. Fix: refill the bucket before each such test; the limit under test stays 10 + 1 per 6 s.
- **Q1 (burst + 6 s for agents).** His answer: take 10 at once, 6 s delay so the agent recovers. Right; plus: 6 s fits inside the agent's turn, 60 s often makes the client or model give up and report a failure.
- **Q2 (fail closed or open).** His answer: fail closed, we can't let a write pass unchecked. Right; the cost to name: in the rare moment the object is unreachable, reps can't record changes.

## Prompt 6: the clean-up alarm (2026-11-30)

**What happens to an object when no requests arrive.** After a short idle time Cloudflare takes it out of memory; its storage stays on disk and the class fields are gone. It is not running and not billed for time. If it has an alarm, Cloudflare wakes it at that time just to call `alarm()`, then it goes idle again. If its storage is empty when it goes idle, it stops existing entirely.

**A trap found while building it.** The first version deleted everything when the alarm fired. But a person who wrote one minute ago still has a half-empty bucket; deleting it hands back the spent tokens, so they could make 10 more changes at once and break "20 a minute". Fix: keep the bucket until it would be full again anyway (one minute after the last write).
- **Q1 (why replace the alarm).** His answer: one alarm per object. Half: that's the platform fact; the design reason is that "untouched for 24 hours" counts from the last change, and a timer per change would fire 24 hours after the first change and delete a draft edited minutes ago.
- **Q2 (why not KV's expiry).** His answer: we can't delete the bucket object. Not quite: KV can expire keys. The reason is KV's consistency: the next message may read an old draft for up to a minute, and two quick changes can overwrite each other (no atomic read-change-write). So the draft can't live in KV, and in the object the alarm is the natural clean-up.
