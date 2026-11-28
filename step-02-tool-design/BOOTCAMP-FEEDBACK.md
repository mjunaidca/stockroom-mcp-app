# Step 02: feedback for the bootcamp (panaversity/learn-mcp)

Things I found in this step that are out of date, unclear or worth improving. Each entry is written so it can be pasted into an issue at https://github.com/panaversity/learn-mcp/issues. This file is mine, not the bootcamp's. Every step folder has its own copy.

Status: **Open** = not reported yet, **Reported** = issue created (link added), **Fixed** = fixed upstream.

## 1. Prompt 1 renames only the Worker, and asks to "build" a project with no build step

- **Status:** Open
- **Where:** `step-02-tool-design/README.md`, prompt 1 (the same copy prompt appears in later steps).
- **Problem:** the prompt says to rename the Worker in the wrangler config. The Step 01 code also carries the old name in `package.json` (`name`) and in `new McpServer({ name: ... })`, which is the server name clients show. Left alone, Claude and ChatGPT report Step 02 as `learn-mcp-step-01`. It also says "confirm the project still builds", but a Worker has no build script before step 9; the check that means something is `npm run typecheck` plus `npm test`.
- **Evidence (2026-11-27):** after copying, `grep -rn learn-mcp-step-01` finds the name in `package.json`, `package-lock.json`, `wrangler.jsonc` and `src/index.ts`.
- **Proposed fix:** "rename the Worker to learn-mcp-step-02 everywhere the old name appears (wrangler config, package.json and the server name in the code), run npm install, then confirm `npm run typecheck` and `npm test` still pass."

## 2. The vendored skill's tool-design code samples are older than the bootcamp's stack

- **Status:** Open
- **Where:** `.claude/skills/build-mcp-server/references/tool-design.md` and `SKILL.md` (used by prompt 2 of this step).
- **Problem:** the guidance (descriptions, tight schemas, annotations, `isError`) is sound, but the samples pass a raw object as `inputSchema` and `outputSchema` (`{ city: z.string() }`), which `@modelcontextprotocol/server` 2.4.0 marks deprecated in favour of `z.object(...)`. `SKILL.md` Phase 6 also says Claude identifies itself "on initialize", and its primitives table lists Sampling; the 2026-07-28 spec removed the `initialize` handshake and deprecated Sampling. AGENTS.md already flags the skill's `McpAgent` example, but not these.
- **Evidence (2026-11-27):** the `registerTool` typings in `@modelcontextprotocol/server` 2.4.0 carry `@deprecated` on the raw-shape overload; AGENTS.md "Coding conventions" lists `initialize` and Sampling as removed and deprecated.
- **Proposed fix:** add a line to prompt 2 (or AGENTS.md's Bundled skills note): "Use the skill's rules, but wrap schemas in `z.object(...)` and ignore its mentions of `initialize` and Sampling."
