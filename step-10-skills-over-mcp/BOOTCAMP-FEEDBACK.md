# Step 10 bootcamp feedback

Issue-ready findings for panaversity/learn-mcp.

## 1. "Make the skill's version change" has no field to change

- **Where:** step-10 README, instruction 5.
- **Problem:** the Skills over MCP spec has no version field. A skill entry lists every file with a `sha256:` digest and size, and the host's approval is bound to those digests; any content change means a new approval.
- **Proposed fix:** "make sure the skill's file digests change whenever its settings change (they do if the settings are rendered into SKILL.md), so the client asks for approval again".

## 2. The prompts do not say the SDK already ships the extension

- **Where:** step-10 README, instruction 4.
- **Evidence:** `@modelcontextprotocol/server` 2.4.0 (the version the bootcamp already pins) exports `SkillsExtension`, `SkillCatalog`, `memorySkillFiles` and `skillEntry` from `@modelcontextprotocol/server/ext/skills`. A per-caller catalog is a `SkillSource` with `list`, `get` and `read`.
- **Proposed fix:** name the import, so learners don't hand-roll `skills/list` handlers.

## 3. Client matrix and Anthropic's announcement disagree

- **Where:** step-10 README support note; https://modelcontextprotocol.io/extensions/client-matrix.
- **Evidence (2026-11-30):** the matrix shows no mark for Claude on the Skills row, while Anthropic's 24 November 2026 product update says public beta in Claude and Claude Code. The matrix's ChatGPT "Partial" links to a section of developers.openai.com/plugins/build/mcp-server that the page does not contain.
- **Proposed fix:** cite the vendors' own pages in the note, and say which plans have it (Pro, Max, Ultra; Team via admin).

## 4. Prompt 1 asks for a new Neon branch

- **Where:** step-10 README, instruction 1. Same as step 08 and 09 feedback #1.
- **Problem:** with an additive migration, reusing the previous branch is safe and avoids new Hyperdrive configs and passwords.

## 5. "Move procedural how-to out of tool descriptions" is too broad

- **Where:** step-10 README, instruction 6.
- **Problem:** a skill loads only when its job comes up, and some clients (ChatGPT today) may not load skills at all. Usage rules that must hold every time a tool runs (cite and abstain for a search tool, paging, replace-not-merge semantics) would be lost if moved.
- **Proposed fix:** "Keep rules that apply every time a tool runs in its description; move procedures for a job that spans several tools into a skill."
