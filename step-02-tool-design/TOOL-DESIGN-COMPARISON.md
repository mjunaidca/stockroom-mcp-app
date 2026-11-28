# Bad tool, good tool: `remove` vs `delete_note`

The same job, deleting one account note, written two ways. The bad version is in [`src/bad-tool.ts`](src/bad-tool.ts) and is never registered. The good version is `delete_note` in [`src/index.ts`](src/index.ts) and is live.

The model never reads either handler. It decides whether to call a tool, and with what, from the name, the description, the input schema and the annotations alone. So that is where the two versions differ.

## Side by side

| | Bad: `remove` | Good: `delete_note` |
| --- | --- | --- |
| **Name** | `remove`: remove what? | `delete_note`: a verb and the thing it acts on |
| **Description** | none | Permanently deletes one note by ID, cannot be undone, use only when the user asks, call `list_notes` first if you have no ID |
| **Input** | `key: string`, anything goes | `id`: a UUID, described as "as returned by list_notes or create_note. Never guess one." |
| **Key built by** | the model (it must know the `note:` layout) | the server (`src/notes.ts`), so only notes can be touched |
| **Annotations** | none | `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: false` |
| **Missing note** | silently "succeeds" | `isError`: no note has that ID, call `list_notes` |
| **Reply** | `"ok"` | `Deleted note <id>.` plus `structuredContent: { id, deleted: true }` |

## Why the good version gets called correctly more often

1. **Picking the tool.** With four notes tools and other connectors installed, a model choosing among tools named `remove`, `delete_note` and (say) a CRM's `delete_contact` has nothing to go on for `remove`. A clear name plus a description that says when to use it, and when to use `list_notes` first, makes the right pick the easy pick.
2. **Filling in the arguments.** "Delete the Friday note" tempts a model to pass a title. `remove` takes any string and quietly deletes nothing. `delete_note` only accepts a UUID, so the bad call fails at once with "id: Invalid UUID", and the description has already told the model where IDs come from, so its next move is `list_notes`, then the right ID.
3. **Knowing what happened.** `"ok"` is the same whether a note was deleted or the key never existed, so the model may tell the user a note is gone when it isn't. `delete_note` either names the deleted ID or says nothing matched and what to do next.
4. **Staying safe.** With no annotations, the host has to assume the worst about `remove` and can't single it out for confirmation. `destructiveHint: true` tells Claude and ChatGPT this is the tool to ask about. And because the server builds the key, a confused model can't delete anything but a note.
5. **Cost.** None of this costs more tokens per turn worth worrying about: a few lines of description and schema, read once per conversation, against wrong calls, retries and a user who stops trusting the assistant.

## Try it yourself

In the MCP Inspector or a client, ask for "delete the note about Karachi Foods" and the good server should lead the model to call `list_notes` first, then `delete_note` with the real ID. To see the bad version fail, temporarily call `registerBadDeleteTool(server)` inside `createServer()` in `src/index.ts`, run `npm run dev`, ask the same thing, and remove the call again before you deploy.
