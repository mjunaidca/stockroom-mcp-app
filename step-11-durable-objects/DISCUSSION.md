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
