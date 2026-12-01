Live MCP URL: https://learn-mcp-step-02.mjunaidca.workers.dev/mcp

# Step 02 notes: designing good tools

A notes toolset (`list_notes`, `get_note`, `create_note`, `delete_note`) stored in Workers KV, designed so the model calls the right tool. Built on a copy of Step 01.


## In my words

_Drafted by Claude from our sessions, at Muhammad's request (2026-12-02); edit any line you'd say differently._

**Done when:** a model can manage notes through four small, well-named tools without guessing: each tool says what it does and when, refuses bad input with an error it can fix, and the same store answers in Claude and ChatGPT.

**What I learned:**
- Tool names, descriptions and schemas are prompts for the model; a vague one gets called at the wrong time.
- Errors are part of the design: say what happened and what to do next, never just fail.
- Annotations (read-only, destructive, idempotent) let the client decide when to ask the user first.

## Progress

- Prompt 1 (2026-11-27): copied Step 01's source and config (`src/`, `test/`, `package.json`, `package-lock.json`, `tsconfig.json`, `vitest.config.ts`, `wrangler.jsonc`, `worker-configuration.d.ts`). Renamed the Worker, the npm package and the `McpServer` name to `learn-mcp-step-02`. `npm install`, `npm run typecheck` and `npm test` pass with the Step 01 pins unchanged (`agents` 0.34.1 still peers `@modelcontextprotocol/server` 2.4.0).

- Prompt 2 (2026-11-27): reviewed the Step 01 tools against the vendored `build-mcp-server` skill (`SKILL.md` Phase 3 and `references/tool-design.md`). Today's tools already follow most of it (descriptions that say what they don't do, described and bounded parameters, `outputSchema` plus `structuredContent`, annotations, `isError` with a next step). The checklist used for the notes tools is in DISCUSSION.md.
- Prompt 3 (2026-11-28): replaced `greet` and `get_time` with `list_notes`, `get_note`, `create_note` and `delete_note`. KV access lives in `src/notes.ts` (layout B: one key `note:<id>` per note, title and date in key metadata). The tools read the binding with `import { env } from "cloudflare:workers"`, because the module-level handler's factory is not given `env`. `wrangler.jsonc` binds `NOTES` with no id yet (local dev and tests need none). `test/stateless.test.ts` (it tested `greet`) is replaced by `test/notes.test.ts`: a full create, read, list, delete round trip across separate requests, 20 concurrent creates with none lost, and schema rejections. Typecheck and 3 tests pass.
- Prompt 4 (2026-11-28): structured output and annotations were already in place from prompt 3, so this was a review. Added a `tools/list` test that checks the annotations and output schemas the host actually receives (4 tests pass).
- Prompt 5 (2026-11-28): probed the real replies first. Bad input already comes back from the SDK as `isError` with the field named; an unknown tool is a protocol error (`-32602`); not-found was already handled. Added: every KV call wrapped so a KV failure returns a retryable `isError` and logs the real error, and an empty later page now says "no more notes after this cursor" instead of "there are no notes yet". 6 tests pass, including a mocked KV failure.
- Prompt 6 (2026-11-28): `src/bad-tool.ts` holds a deliberately bad delete tool (`remove`: vague name, no description, `key: string`, no annotations, raw KV key, bare "ok"). It is not imported by `index.ts`, so it is never live; the `tools/list` test fails if anything but the four notes tools is exposed. `TOOL-DESIGN-COMPARISON.md` compares it with `delete_note`.
- Prompt 7 (2026-11-28): deployed by Claude at Muhammad's request (version 47a59eb6). Live smoke test with curl: `tools/list` shows the four tools with their annotations; create, get, delete and list worked against the real KV namespace, and the test note was deleted. Tested by Muhammad in Claude and ChatGPT the same day: results below, screenshots `claude.png` (create_note) and `chatgpt.png` (list_notes, then get_note).

## Tool-selection prompts (prompt 7)

| # | Prompt | Expected tool calls |
| --- | --- | --- |
| 1 | Save a note: called Ali at Karachi Foods, he wants the new price list on Friday. | `create_note` |
| 2 | What account notes do we have? | `list_notes` |
| 3 | What exactly did Ali at Karachi Foods ask for? | `list_notes`, then `get_note` |
| 4 | Delete the Karachi Foods note. | `list_notes`, then `delete_note` (host asks to confirm) |
| 5 | Delete the note about Lahore Traders. | `list_notes`, finds none, says so; no `delete_note` call |

## What the two clients actually did (2026-11-28)

| # | Claude | ChatGPT |
| --- | --- | --- |
| 1 Save | `create_note` with a clean title and body | `create_note` (this is the 07:02 note) |
| 2 List | `list_notes` (limit 50) | `list_notes`, noticed the two notes look like duplicates |
| 3 What did Ali ask | Answered from memory with **no tool call**; called `get_note` only after a nudge | `get_note`, but its answer added "4 December 2026", a date the note does not contain |
| 4 Delete | No call. The model asked for confirmation itself before deleting | No call. Asked whether to delete both duplicates |
| 5 Lahore Traders | `list_notes`, found none, deleted nothing | `list_notes`, found none, deleted nothing |

What this shows:
- **Tool choice was right every time a tool was called**, and neither client guessed an ID or deleted the wrong note.
- **Both clients share one store.** Claude saw ChatGPT's note and called it "someone else's". There are no users yet; step 04 makes notes per user.
- **A model can skip a read tool** when it thinks it already knows the answer (Claude, prompt 3), and **can embellish a result** (ChatGPT's date). The server can't prevent either; descriptions can only make the right call easy.
- **`destructiveHint` wasn't exercised:** neither model reached a `delete_note` call, because both asked first in the chat. Whether the host itself shows a confirmation dialog is still untested.

## Before deploying: create the KV namespace

```bash
npx wrangler kv namespace create learn-mcp-step-02-notes
```

Done 2026-11-28: namespace `learn-mcp-step-02-notes` created, its id is in `wrangler.jsonc` under the binding `NOTES`, without `"remote": true`, so local dev and tests never touch the live notes.

## Findings

- Upstream (panaversity/learn-mcp) is 2 commits ahead of this fork. Its only change to this step's README adds an "In the Agent Factory Stack" paragraph; the prompts are the same.
