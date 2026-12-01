# Step 15 bootcamp feedback

Issue-ready findings for panaversity/learn-mcp.

## 1. Prompt 1 still asks for a new Worker name and a Neon branch

- **Status:** open (same as step 13 finding 2 and step 14 finding 1).
- **Where:** `step-15-events/README.md`, instruction 1.
- **Problem:** the free plan allows 10 D1 databases, used up by step 13, so a per-step Worker with its own auth database no longer fits. The prompt also asks for a connection string in `.dev.vars`, but since step 6 the Worker reaches Postgres only through Hyperdrive.
- **Proposed fix:** from step 13, keep one stable Worker and add only additive migrations; drop the `.dev.vars` connection string from the prompt.

## 2. "compatibility_date = the day the step is created" can break the tests

- **Status:** open.
- **Where:** `AGENTS.md` tech stack row ("Each step sets `compatibility_date` to the day it is created").
- **Problem:** the local runtime that the pinned Wrangler and test plugin ship (workerd 1.20261123.1) only accepts dates up to 2026-11-30. With 2026-12-01 every test file failed to start ("This Worker requires compatibility date 2026-12-01, but the newest date supported by this server binary is 2026-11-30").
- **Proposed fix:** "set `compatibility_date` to the newest date your installed Wrangler supports, normally today or a day or two earlier".

## 3. The step says to keep subscriptions in the user's Durable Object, but delivery needs them by company

- **Status:** open (design note, see DISCUSSION.md prompt 2).
- **Where:** "What you will build" and instruction 4.
- **Problem:** to deliver an `order.created` event the server must find every subscriber in that company. A per-user `UserState` object can only be asked by name, so finding "everyone in company X who subscribed" needs a second index anyway. The threshold "last sent" state is a company fact (the month's total), not a per-user one.
- **Proposed fix:** let the learner choose where subscriptions live, and teach the trade-off (per-user object plus an index, a company object, or a table under row-level security).

## 4. The Events extension needs features the SDK doesn't have yet

- **Status:** open (support note).
- **Where:** the client-support note at the top of the step.
- **Problem:** `@modelcontextprotocol/server` 2.4.0 has no Events helper (the TypeScript SDK work is an open pull request under an experimental `ext/events` path, per SEP-3415), so `events/list`, `events/poll` and the rest are registered by hand, like Tasks in step 14.
- **Proposed fix:** say so in the note, so learners don't search for an API that isn't released.

## 5. The MCP Inspector can't be the fallback for testing Events

- **Status:** open (same as step 14 finding 2, for Tasks).
- **Where:** instruction 6 ("using the MCP Inspector where a client doesn't support Events yet").
- **Problem:** the client matrix (2026-12-01) lists no Events support in the Inspector. Claude has none either, and ChatGPT only webhook delivery.
- **Proposed fix:** test `events/poll` and webhooks through the server's own test suite (requests to `/mcp` plus a fake signed receiver), and test the `list_recent_events` fallback in Claude and ChatGPT.

## 6. "Publish events through a queue" needs the outbox pattern to be correct

- **Status:** open (teaching suggestion).
- **Where:** instruction 4.
- **Problem:** if the tool writes the order and then sends the event to a queue as two separate steps, a crash in between loses the event, and a queue send before the commit can announce an order that then rolls back. The prompt doesn't mention it, and most learners will write exactly that.
- **Proposed fix:** name the transactional outbox in the step: write the event row in the order's transaction, and let the queue only deliver what is already saved.
