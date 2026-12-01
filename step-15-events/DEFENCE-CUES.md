# Step 15 defence cues

Cues, not a script. Up to five minutes, in your own words, recorded the same day. Put the link in NOTES.md.

## 1. It works (about 1 minute)

- Show Claude: record an order, then ask "anything new?" and point at `list_recent_events`: the event, its ID, and the suggested next call.
- Say in one sentence why Claude gets the fallback tool and not real events: what did the log line `clientExtensions` show?
- If you set a small monthly target: show `sales.threshold_reached` and the offer to start the report.

## 2. One tool end to end: create_order and its event (about 1.5 minutes)

Walk the path, and at each stop say what would go wrong without it:
- the order and the event are written in **one transaction** (the outbox). What happens to the event if the order fails halfway?
- the per-company lock before the event is written. What could a poll miss without it? (Think: seq 41 and 42, committed in the wrong order.)
- after the commit, **one** queue message. Why not deliver to webhooks inside the tool?
- the consumer fans out to one message per subscriber. Why one per subscriber and not one for all?
- the receiver: signature, challenge, `webhook-id`. What does the receiver do with a second copy?

## 3. One tenant-isolation decision (about 1 minute)

Pick one and defend it:
- **Events live in Neon under row-level security**, not in a Durable Object or KV. The company comes from the token; a poll from Indus can't read Alpha's rows even with Alpha's cursor (the test passes Alpha's cursors to Bravo).
- **Authority at delivery time:** a subscriber removed from the company gets nothing more, and the subscription is deleted. Why check at delivery and not only at subscribe time?
- **A suggestion is not a permission:** `nextAction` suggests `start_sales_report`, but only an admin can publish it.

## 4. One change you made, or would make (about 1 minute)

Ideas, choose your own:
- You took my four picks while asleep. Which one would you change now, and why? (For example: the README wanted subscriptions in `UserState`; we used a Neon table. Defend or reverse it.)
- Push (`events/stream`) is not offered. What would it cost on Workers, and when would it be worth it?
- The gap we know about: if the queue is down at the moment of an order, webhooks for it are never sent. How would a scheduled sweep fix it?

## Words to use correctly

outbox, cursor, at-least-once, idempotent receiver (dedupe by ID), fan-out, SSRF, HMAC signature, authority at run time.
