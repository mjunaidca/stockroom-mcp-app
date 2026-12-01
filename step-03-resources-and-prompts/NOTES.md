Live MCP URL: https://learn-mcp-step-03.mjunaidca.workers.dev/mcp

# Step 03 notes: resources and prompts

The Step 02 notes server, now also publishing each note as a resource (`note://{id}`) and offering one prompt (`summarize_notes`). The four notes tools stay, so the same data is reachable all three ways.


## In my words

_Drafted by Claude from our sessions, at Muhammad's request (2026-12-02); edit any line you'd say differently._

**Done when:** notes show up as resources the user can attach, and a prompt summarizes recent notes, in both clients; and I know when a resource or a prompt beats a tool.

**What I learned:**
- Tools are for the model to act, resources are for the user to attach, prompts are user-started templates.
- Clients read the resource list when they connect, so a new resource only appears after reconnecting (seen live in Claude).
- Prompts are rarely used now; skills (step 10) are the better home for reusable procedures.

## Progress

- Prompt 1 (2026-11-28): copied Step 02's source and config (`src/index.ts`, `src/notes.ts`, `test/notes.test.ts`, `package.json`, `package-lock.json`, `tsconfig.json`, `vitest.config.ts`, `wrangler.jsonc`, `worker-configuration.d.ts`). Left out Step 02's own teaching files (`src/bad-tool.ts`, `TOOL-DESIGN-COMPARISON.md`) and my per-step files. Renamed the Worker, the npm package and the `McpServer` name to `learn-mcp-step-03`. `npm install`, `npm run typecheck` and `npm test` (6 tests) pass with the pins unchanged (`agents` 0.34.1 still peers `@modelcontextprotocol/server` 2.4.0). The `NOTES` binding now points at the new `learn-mcp-step-03-notes` namespace (id `bf23d6f4...4a42`); the second binding the Wrangler wizard added (`learn_mcp_step_03_notes`, `remote: true`) was removed so tests stay local.
- Prompt 3 (2026-11-28): every note is now also a resource. One resource template, `note://{id}`, in `src/index.ts`: its list callback shows up to 100 notes in `resources/list` (title, `text/plain`, `lastModified`), and its read callback returns the title, creation time and text. A missing note, or a URI that is not a UUID, is error `-32602` with the URI in `data`, as the spec requires (never empty `contents`). `create_note` and `delete_note` call `handler.notify.resourcesChanged()`. Test helpers moved to `test/helpers.ts`; `test/resources.test.ts` adds 5 tests (11 pass): the server advertises `resources.listChanged`, the template, list then read, delete then not-found, and a non-UUID URI.
- Prompt 4 (2026-11-28): notes now have optional tags (Muhammad's choice A). `create_note` takes up to 5 (lowercase letters, digits and dashes, cleaned up and de-duplicated), they are stored in the note and in its KV metadata, `list_notes` takes an optional `tag` filter, and older notes without tags read as `tags: []`. Added the `summarize_notes` prompt with an optional `tag` argument: its one user message gives the date range (the last 7 days, since the model has no clock), tells the model to page through `list_notes` (with the tag) and read each note with `get_note`, and says how to lay out the summary. `test/prompts.test.ts` adds 4 tests and `test/notes.test.ts` 3 tag tests (18 pass).
- Prompt 5 (2026-11-28): reviewed every feature as a tool, a resource or a prompt (below). No code change: nothing needs to move in this step, and the one suggested addition (autocomplete for the tag) is offered as a choice.
- Prompt 6 (2026-11-28): deployed by Claude at Muhammad's "deploy" (version 1825a84c, binding `NOTES` on namespace `learn-mcp-step-03-notes`). Live smoke test with curl: create (with a tag), `resources/templates/list`, `resources/list`, `resources/read`, `prompts/get` with a tag, delete, then read again (not-found, `-32602`) all behaved as in the tests. The test note was deleted. Client testing: see below.

## Tool, resource or prompt? (prompt 5)

The test for each feature: who should decide that it is used? If it is the model, during a task, it is a tool. If it is the person or the app, attaching data on purpose, it is a resource. If it is the person starting a known task, it is a prompt.

| Feature | Primitive | Why | Move it? |
| --- | --- | --- | --- |
| `list_notes` | Tool | The model needs it mid-task to find IDs ("delete the Karachi Foods note"), with parameters it chooses (limit, cursor, tag). | No |
| `get_note` | Tool | Same data as the resource, but the model must be able to fetch a note by itself after `list_notes`; it can't attach resources on its own. | No. Keeping both is deliberate. |
| `create_note` | Tool | It changes data. Anything with a side effect must be a tool, so the model calls it and the host can confirm it. | No |
| `delete_note` | Tool | Changes data and can't be undone. `destructiveHint: true` lets the host ask first. A resource or prompt has no way to do this. | No |
| `note://{id}` | Resource (template) | A person attaching "this account's note" on purpose, before asking a question. Read-only, with a stable address. | No |
| `resources/list` (up to 100 notes) | Resource list | What a host shows in its attach menu. It is a browse list for people; the model pages with `list_notes` instead. | No |
| `summarize_notes` | Prompt | A task a manager starts on purpose, with one choice (the tag). | Yes, in step 10: becomes a skill the model loads itself |
| list-changed notice | Notification | Tells an open attach menu to refresh after a create or delete. Notes are never edited, so there is no per-note `resources/updated` and no `subscribe` capability. | No |

**Suggestions.**

1. **Nothing moves now.** The duplication between `get_note` and `note://{id}` is the point of the step: the same data, with the model in control through one door and the person through the other.
2. **Autocomplete for tags (optional, small).** MCP has a `completion/complete` request: when a person types the `tag` argument of `summarize_notes`, the client can ask the server for matching tags. The SDK supports it with `completable(...)` on the argument. It would make the prompt easier to use where clients show it. Not built; offered as a choice.
3. **Step 10:** move `summarize_notes` into a skill, and keep the prompt only if a one-click button still earns its place.

## Why MCP prompts are rarely used, and how a skill (step 10) differs

A prompt is a message template that the **person** picks, usually from a slash menu or a "+" menu. When they pick it, the client calls `prompts/get` and drops the messages into the chat. `summarize_notes` works that way. Prompts are still in the 2026-07-28 spec and are not deprecated, but few servers ship them, because:

- **The user has to know it exists and go and find it.** Nothing happens unless a person opens the menu and picks it. The model never reaches for a prompt by itself, so a prompt can't help in the middle of a task.
- **Client support is uneven.** A prompt only exists for the user if the client draws a menu for it. Claude does. Whether ChatGPT does is recorded in the test results below (prompt 6). A client with no prompt menu simply never offers it.
- **It loads everything, every time.** Picking the prompt pastes its whole text in at once, even if the task needs only part of it.

A **skill served over MCP** (step 10, the `io.modelcontextprotocol/skills` extension) is packaged know-how, such as "how to prepare the weekly summary" with the steps, the layout and the pitfalls. It differs in three ways:

| | MCP prompt | Skill over MCP |
| --- | --- | --- |
| **Who picks it** | The person, from a menu | The model, when the skill's short description matches the task (the client may ask the person to approve a skill the first time) |
| **When it loads** | All of it, the moment it is picked | Only its name and description at first; the full text is read (as a `skill://` resource) only when the model needs it ("progressive disclosure") |
| **Across clients** | Only where the client draws a prompt menu | Where the client supports the extension (public beta in Claude since 2026-11-24, partial in ChatGPT), and it rides on resources, which more clients already read |

So for Stockroom, "summarize the week's notes" is better as a skill once step 10 arrives: a manager can just ask "how did this week go?" and the model loads the procedure itself. The prompt stays here because the step teaches all three primitives, and because a one-click button is still a fine shape for a task a person starts on purpose.

## Checking the list-changed notice by hand

The test runner cannot read one request's stream from inside another request ("Cannot perform I/O on behalf of a different request"), so this is checked against `npm run dev` with two terminals. Terminal 1 holds a listen stream open:

```bash
curl -sN http://localhost:8787/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -H 'mcp-protocol-version: 2026-07-28' -H 'mcp-method: subscriptions/listen' -d '{"jsonrpc":"2.0","id":9,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

Terminal 2 creates a note:

```bash
curl -s http://localhost:8787/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' -H 'mcp-protocol-version: 2026-07-28' -H 'mcp-method: tools/call' -H 'mcp-name: create_note' -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"create_note","arguments":{"title":"x","body":"y"},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

Terminal 1 first prints `notifications/subscriptions/acknowledged`, then `notifications/resources/list_changed` right after the create. Verified 2026-11-28.

## Findings

- The copied `wrangler.jsonc` carries Step 02's KV namespace id. Deploying it unchanged would make Step 03 share Step 02's live notes, so Step 03 gets its own namespace, `learn-mcp-step-03-notes`.
- The in-memory notice bus only reaches listen streams on the same copy of the Worker. It worked under `wrangler dev` (one copy). On the deployed Worker a create served by another copy will not reach a listener; that is expected for this step (see DISCUSSION.md), and step 11 is where shared state arrives.
- On the 2026-07-28 protocol the handler checks standard headers: `MCP-Protocol-Version` and `Mcp-Method` on every request, and `Mcp-Name` (the tool name or resource URI) for `tools/call` and `resources/read`. Without `Mcp-Name` it answers HTTP 400, code `-32020`. Older-style requests without the `_meta` envelope still go through the legacy fallback, which is what the tests use.
- The SDK's `resources/list` ignores the cursor, so the list is capped at 100 (`RESOURCE_LIST_LIMIT`). `list_notes` still pages.
- The tag filter runs on one KV page at a time, because KV filters by key prefix only. A page can come back with no matches while later pages still have some; `list_notes` then says "more pages exist", and the prompt tells the model to keep paging until `nextCursor` is null. Step 5 moves notes to Postgres, where `WHERE ... tag` filters in the database.
- KV lists are eventually consistent. Right after `delete_note`, the live `resources/list` still showed the deleted note, while `resources/read` already said not-found; about a minute later the list was empty. So an attach menu can show a note that is gone for up to ~60 seconds, and reading it gives a clear not-found error. Acceptable for notes; Postgres in step 5 removes it. (The local tests don't show it, because local KV is immediately consistent.)
- claude.ai reads the resource list when the connector connects and does not refresh it from our list-changed notice (it holds no `subscriptions/listen` stream). Notes saved after connecting did not show in the **+** menu (`claude-prompt.png`: only the prompt); after disconnecting and reconnecting the connector they did (`claude-resources.png`). Tested 2026-11-28. So for Claude, "new note" means "reconnect to see it in the attach menu"; the tools always see the live notes.

## What the two clients actually did (2026-11-28)

| Check | Claude (claude.ai) | ChatGPT (custom plugin) |
| --- | --- | --- |
| Attach menu lists the notes as resources | Yes, under **+**, Plugins, StockRoom, "Add from StockRoom", but only after reconnecting the connector (`claude-prompt.png` before, `claude-resources.png` after) | No attach menu for the server. Asked "do you have resources and prompts of this mcp", it described only the tools (`chatgpt.png`) |
| Prompt `summarize_notes` offered | Yes, "Summarize account notes" in the same menu | No |
| Run `summarize_notes` (no tag) | Claude put the prompt's message into its sandbox as a file (`summarize_notes_text`), read it, then called `list_notes` once and `get_note` for all four notes, and wrote the summary grouped by customer with dated follow-ups first. It noticed each customer's note was saved twice (`claude-prompt-run.png`) | No prompt menu |
| Attach a note, then ask "What does Ali want?" | Claude put the note into its sandbox as a 161-byte text file, read it there, and answered from it. No `get_note` call: the resource did the job (`claude.png`) | Not possible; the tools still work (`create_note` with a tag saved the Lahore Traders note) |

Findings from the run:

- Claude handles a picked prompt the same way as an attached resource: the prompt's message arrives as an uploaded file, not as a typed message. The model then followed it exactly (list, then read every note, then the layout asked for).
- Claude turns an attached resource into an uploaded file in its code sandbox (`/mnt/user-data/uploads/<id>-<title>`), so plain-text resources with a clear title work well there.
- Claude worked out "by Friday" as Friday 4 December from today's date (Saturday 28 November). The note itself has no date for "Friday"; a note that says "this Friday" is only clear next to its `createdAt`, which is why the resource text includes it.
- ChatGPT shows only the tools for a custom MCP server today, so a ChatGPT user reaches the same notes through `list_notes` and `get_note`. Keeping the tools next to the resource is what keeps the step working in both clients.
