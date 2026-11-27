# Step 01: feedback for the bootcamp (panaversity/learn-mcp)

Things I found in this step that are out of date, unclear or worth improving. Each entry is written so it can be pasted into an issue at https://github.com/panaversity/learn-mcp/issues. This file is mine, not the bootcamp's, so it does not conflict when I sync my fork. Every step folder has its own copy of this file.

Status: **Open** = not reported yet, **Reported** = issue created (link added), **Fixed** = fixed upstream.

## 1. Step 01 prompt 1 never names the SDK package

- **Status:** Open
- **Where:** `step-01-hello-world/README.md`, prompt 1 ("MCP SDK v2").
- **Problem:** "MCP SDK v2" is not a package name. The `agents` package lists **both** `@modelcontextprotocol/sdk` (v1) and `@modelcontextprotocol/server` (v2) as optional peers, and most tutorials still show v1, so an agent can install the wrong one.
- **Evidence (2026-11-27):** `npm view agents peerDependencies` shows `"@modelcontextprotocol/sdk": "1.32.2"` and `"@modelcontextprotocol/server": "2.4.0"`. Cloudflare's handler page: `import { McpServer } from "@modelcontextprotocol/server"`.
- **Proposed fix:** in prompt 1, write "MCP SDK v2 (the `@modelcontextprotocol/server` package, at the exact version your `agents` release lists as its peer; never `@modelcontextprotocol/sdk`, which is v1)".

## 2. Prompt 5 names a test package that is now deprecated

- **Status:** Open
- **Where:** `step-01-hello-world/README.md`, prompt 5 ("Vitest and the Workers test pool"), and AGENTS.md / step 17 wherever "the Workers test pool" is named.
- **Problem:** "the Workers test pool" is `@cloudflare/vitest-pool-workers`, which Cloudflare has renamed to `@cloudflare/vitest-plugin`. The old package is deprecated, "will not receive future updates", supports only Vitest 4 (npm now installs Vitest 5 by default), and its pinned dependencies fail `npm audit`. An agent following the prompt literally installs it.
- **Evidence (2026-11-27):** `npm view @cloudflare/vitest-pool-workers deprecated` prints the rename notice. With `vitest-pool-workers@0.23.0` installed, `npm audit` reports 6 high severity advisories (bundled `undici` and `zod`). With `@cloudflare/vitest-plugin@1.9.2` and `vitest@5.1.2`, `npm audit` reports 0, and the test passes. The config import is `cloudflareTest` from `@cloudflare/vitest-plugin`, and tests call the Worker with `import { exports } from "cloudflare:workers"` (`SELF` from `cloudflare:test` is deprecated).
- **Proposed fix:** prompt 5 says "Vitest and Cloudflare's Vitest plugin (`@cloudflare/vitest-plugin`, formerly `@cloudflare/vitest-pool-workers`)".

## 3. Where the handler is created: Cloudflare's example vs the bootcamp

- **Status:** Open
- **Where:** `step-01-hello-world/README.md` prompt 1 and Key concepts ("Create the handler once at module level").
- **Problem:** Cloudflare's own hello example calls `createMcpHandler(createServer)` inside `fetch` on every request. A learner comparing the two will think one is wrong. Both work; module level is only *required* once the server sends notifications.
- **Evidence:** Cloudflare handler API page: create the handler once at module scope for `notify` and subscriptions, because they belong to the handler instance.
- **Proposed fix:** add one sentence to Key concepts: "Cloudflare's small example builds the handler inside `fetch`; we build it once because Step 15 (Events) needs it to remember subscribers."

## 4. The skill's "fetch Claude's connector docs first" instruction

- **Status:** Open
- **Where:** `.claude/skills/build-mcp-server/SKILL.md` ("fetch `https://claude.com/docs/llms-full.txt`").
- **Problem:** the step does not say whether learners should let Claude do this. It is a large download that matters mostly when connecting and publishing.
- **Proposed fix:** mention it at prompt 7 (connecting), where those docs are needed.

## 5. Prompt 3 doesn't say which schema form to use, and the deprecated one is easy to copy

- **Status:** Open
- **Where:** `step-01-hello-world/README.md`, prompt 3 ("Write clear descriptions and input schemas").
- **Problem:** SDK v2 accepts two forms for `inputSchema`: `z.object({ name: z.string() })` and the raw shape `{ name: z.string() }`. The raw shape is marked `@deprecated` in SDK 2.4.0, but Cloudflare's handler page still uses it in one example and most v1 tutorials use it, so an agent will often write it. It still works, so nobody notices.
- **Evidence (2026-11-27):** `node_modules/@modelcontextprotocol/server/dist/mcp-*.d.mts`: "@deprecated Wrap with `z.object({...})` instead."
- **Proposed fix:** prompt 3 adds "Wrap every input and output schema in `z.object(...)`; the raw-shape form is deprecated in SDK v2."

## 6. The Inspector now wants a newer Node 24 than "Node 24 or later"

- **Status:** Open
- **Where:** root `README.md` prerequisites and `step-00-readiness-check/README.md` (Node 24 or later); `step-01-hello-world/README.md` prompt 4.
- **Problem:** `@modelcontextprotocol/inspector` 2.16.0 declares `engines.node: ^22.23.4 || ^24.22.1 || >=26.12.1`. A learner who passed Step 00 with Node 24.18.0 gets an `EBADENGINE` warning on first run. It still works today, but the readiness check passes a version the tool says it does not support.
- **Evidence (2026-11-27):** `npx @modelcontextprotocol/inspector@2.16.0 --help` on Node v24.18.0 prints the warning; `tools/list` and `tools/call` through `--cli` still succeed.
- **Proposed fix:** Step 00 asks for the current Node 24 LTS patch (24.22.1 or later), or prompt 4 says the warning is harmless.

## 7. The step never says which ChatGPT plan can add a custom MCP server

- **Status:** Open
- **Where:** `step-01-hello-world/README.md` prompt 7 and the submission checklist ("It works in ChatGPT"); root `README.md` prerequisites.
- **Problem:** every step is "done" only when it works in ChatGPT, but OpenAI's help article limits custom MCP servers by plan. A learner on the wrong plan cannot finish Step 01 and finds out at the last prompt.
- **Evidence (2026-11-27):** OpenAI help article 12584461, "Availability and requirements": custom MCP server connections are available for Business and Enterprise/Edu on ChatGPT web; its FAQ says Pro users can connect custom MCP servers with read/fetch permissions. Free, Go and Plus are not mentioned. Web only, not mobile. The developer guide (`developers.openai.com/api/docs/guides/custom-mcp-server`) does not state plan eligibility. The article also says Developer Mode no longer needs to be turned on first.
- **Update (2026-11-27):** it worked on my ChatGPT account, whose chat window shows an "Upgrade" button, so it is not limited to Business or Enterprise in practice. OpenAI's article and the product disagree, which is one more reason the step should say what is known to work.
- **Proposed fix:** state the required ChatGPT plan in the root README prerequisites and in Step 00's readiness check, with a link to the help article, and say what a learner without that plan should submit instead.

## 8. Claude side: the menu is now "Customize > Connectors", and Desktop needs no separate setup

- **Status:** Open
- **Where:** `step-01-hello-world/README.md` prompt 7 and "What you will learn" ("Add the server as a custom connector in claude.ai and Claude Desktop").
- **Problem:** the wording suggests two setups. Anthropic's docs say remote connectors are configured on the Claude account and are available in every client (claude.ai, Claude Desktop, mobile). Free plans are limited to one custom connector, which matters because each step deploys a new Worker with a new URL.
- **Evidence (2026-11-27):** `claude.com/docs/connectors/custom/add-unlisted` and support article 11175166.
- **Also:** both Claude and ChatGPT now file custom MCP servers under "Plugins" in their UI, while the bootcamp says "custom connector".
- **Proposed fix:** say "add it once in Customize > Connectors; it then appears in Claude Desktop too", and tell Free-plan learners to remove the previous step's connector before adding the next.
