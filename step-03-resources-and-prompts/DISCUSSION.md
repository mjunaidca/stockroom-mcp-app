# Step 03 discussion: what I asked and what I learned

My questions while building this step, with the answers, in the order I asked them. Code quotes are from `src/` in this folder.

## Prompt 2: the three primitives, and the plan

Sources: the vendored skill's `references/resources-and-prompts.md`, the 2026-07-28 spec pages for resources, prompts and subscriptions, and the `@modelcontextprotocol/server` 2.4.0 typings in `node_modules`.

**Who controls what.**

| Primitive | Who decides it is used | What it is | In this server |
| --- | --- | --- | --- |
| Tool | the **model** | a function with side effects or parameters | `list_notes`, `get_note`, `create_note`, `delete_note` |
| Resource | the **app or user** ("application-driven" in the spec) | read-only data at a URI, attached on purpose | each note at `note://{id}` |
| Prompt | the **user** ("who decides when it is used, not who authors it") | a message template, usually a slash command | `summarize_notes` |

**What I checked, and what it changes.**

- Custom URI schemes such as `note://` are allowed if they follow RFC 3986. A missing note must be an error (`-32602`), never an empty `contents` array.
- In 2026-07-28 there are no sessions. A client that wants change notifications opens a long-lived `subscriptions/listen` request and says which ones it wants (`resourcesListChanged: true`). The SDK's handler returns a `notify` object, and `handler.notify.resourcesChanged()` publishes to those open streams.
- That publisher is an in-memory bus. It only reaches listen streams held open by the **same Worker instance**. A create handled by another instance (another city, or a fresh isolate) never reaches them. Fine for this step: the notification is a hint to re-list, and missing one only means the client's list is stale until it asks again. A cross-instance fan-out needs Durable Objects (step 11).
- The SDK's `resources/list` handler ignores the cursor and never returns `nextCursor`, so the list a template returns has to be capped.
- Step 02 notes have no tags, so `summarize_notes`'s optional `tag` argument has nothing to filter on yet.

**Decisions (2026-11-28).** Muhammad chose: A (a), add optional tags to notes (done in prompt 4, where the prompt needs them); B (a), cap `resources/list` at 100 notes.

## Prompt 3: why the list-changed notice only reaches some clients

`handler.notify.resourcesChanged()` publishes to an in-memory list of listeners inside the `handler` object at the bottom of `src/index.ts`. A listener is a client's open `subscriptions/listen` request on this same handler, in this same copy of the Worker. Cloudflare runs many copies of a Worker (one per location, sometimes several), and each has its own `handler` with its own listener list. So a `create_note` that runs in Karachi cannot reach a listener connected to a copy in Frankfurt. That's fine for this step, because the notice only means "your list may be stale, list again". A client that misses it still sees the new note the next time it calls `resources/list`, and nothing is lost or wrong. Making every listener hear every change needs one shared place that all copies talk to, which is what Durable Objects give us in step 11.

## Prompt 4: why the prompt doesn't read the notes itself

`prompts/get` could read KV and paste the notes straight into the message. I kept it to instructions because a prompt is meant to build a message, not do work: it then always costs nothing to fetch, and the model reads live notes with the same tools it uses elsewhere. The one thing the prompt does compute is the date range, because the model has no clock (the same reason Step 01 had a `get_time` tool).

Tags are filtered after KV returns a page (`src/notes.ts`, `listNotes`), because KV can only filter by key prefix. That is why a filtered page can be empty while `nextCursor` is not null, and why the prompt says to keep paging.
