# Step 02 discussion: what I asked and what I learned

My questions while building this step, with the answers, in the order I asked them. Code quotes are from `src/index.ts` in this folder.

## Prompt 2: what makes a well-designed MCP tool?

From the `build-mcp-server` skill (`references/tool-design.md`), the checklist I will hold the notes tools to:

1. **Name** is a clear verb_noun, 64 characters at most.
2. **Description** says what it does, what it returns, and what it does *not* do, naming the sibling tool to use instead.
3. **Every parameter is described** and typed as tightly as possible: bounded strings, enums for choices, `.int().min().max().default()` for limits.
4. **Reads and writes are separate tools.** One tool that both reads and deletes is rejected by the Anthropic Directory.
5. **Every tool has `title`, `readOnlyHint` and `destructiveHint`.** Hosts use them to auto-approve reads and confirm deletes.
6. **Returns** carry the IDs the model needs next, short confirmations for writes, and say so when a list is cut short. `structuredContent` plus a text fallback.
7. **Errors** come back as `isError: true` with a next step ("not found, call list_notes to see valid IDs"), never a thrown exception.
8. **Descriptions never instruct the model how to behave** ("always call X first"). Review treats that as prompt injection.
9. **One tool per action** while there are fewer than about 15.

The skill's *code samples* are older than our pins: they pass a raw shape as `inputSchema` (deprecated in `@modelcontextprotocol/server` 2.4.0, so we wrap in `z.object`), and they mention the `initialize` handshake and Sampling, which the 2026-07-28 spec removed and deprecated. Follow its rules, not its snippets.

## Prompt 3: how should notes be laid out in KV?

Options I was given: (A) one key per note, list then get each one; (B) one key per note with title and date in the key's metadata; (C) all notes in one JSON key; (D) one key per note plus an index key. **I chose B.** `list_notes` costs one KV call however many notes there are, and one key per note means two writes never overwrite each other. C and D read, change and write back a shared key, and KV has no locking, so a note can silently disappear when two writes overlap. The test `keeps every note when 20 are created at the same time` proves B holds up.

**Why not keep notes in the Worker's memory?** Cloudflare runs many copies (isolates) of the Worker in many places and starts or drops them whenever it likes. A note held in a variable lives in one copy only: the next call may land on a different copy that never saw it, and the copy holding it can be thrown away at any moment. KV is outside every copy, so all of them read the same notes.

**Why does `delete_note` say `idempotentHint: true` when a second delete returns an error?** Idempotent is about the effect on the data, not the reply: deleting the same note twice leaves the store exactly as deleting it once.

## Prompt 4: structured output, annotations, and how Claude and ChatGPT use them

**Two copies of every result.** `structuredContent` is typed JSON that matches the tool's `outputSchema`; a client can check it and, from step 9, a widget can draw it. `content[].text` is a short line for any client that ignores `structuredContent`. Both say the same thing.

**What each tool declares:**

| Tool | readOnlyHint | destructiveHint | idempotentHint | openWorldHint |
| --- | --- | --- | --- | --- |
| list_notes | true | false | | false |
| get_note | true | false | | false |
| create_note | false | false | false (twice = two notes) | false |
| delete_note | false | true | true (twice = same as once) | false |

**How hosts use them.** Claude groups a connector's tools into read-only and write tools by `readOnlyHint`, and lets you set "always allow" or "needs approval" for each group or tool. ChatGPT runs read-only tools straight away and asks you to confirm a tool that writes before it runs. `destructiveHint` is a reason to ask even when writes are allowed. The spec calls them *hints*: a client must not trust them from a server it doesn't trust, so they never replace real checks on the server (step 16 adds elicitation confirmations for deletes).

## Prompt 5: errors the model can act on

What the server returned before any change (probed with a throwaway test):

| Call | Reply | Good enough? |
| --- | --- | --- |
| `create_note` with an empty title | `isError`: "Input validation error: … title: Too small" | Yes. The SDK checks the schema and names the field |
| `get_note` with `id: "note-1"` | `isError`: "… id: Invalid UUID" | Yes, and the `id` description already says where IDs come from |
| `get_note` / `delete_note` for a missing ID | `isError`: "No note has the ID …. Call list_notes …" | Yes, written in prompt 3 |
| `list_notes` with a junk cursor | "There are no notes yet." | **No.** It sounds like the store is empty. Now: "No more notes after this cursor. Call list_notes without a cursor…" |
| Any tool while KV is down | an exception from KV | **No.** Now: "The notes store could not be reached just now. Nothing was changed. Try again", with the real error in the Worker logs |
| A tool that doesn't exist | protocol error `-32602` | Right: that is a client bug, not something the model fixes by retrying |

**Rule of thumb:** an error the model can fix (bad input, wrong ID, try again) is a *tool* error with `isError: true` and a next step. A broken request is a *protocol* error. Internal details (status codes, stack traces) go to logs, never to the model: it can't act on them, and they leak how the system is built.
