# Step 00: feedback for the bootcamp (panaversity/learn-mcp)

Things I found in this step that are out of date, unclear or worth improving. Each entry is written so it can be pasted into an issue at https://github.com/panaversity/learn-mcp/issues. This file is mine, not the bootcamp's, so it does not conflict when I sync my fork. Every step folder has its own copy of this file.

Status: **Open** = not reported yet, **Reported** = issue created (link added), **Fixed** = fixed upstream.

## 1. README assumes the folder is called `learn-mcp`

- **Status:** Open
- **Where:** root `README.md` and step READMEs ("your `learn-mcp` folder").
- **Problem:** a learner who renames their fork (mine is `stockroom-mcp-app`) has a different folder name.
- **Evidence:** my fork is a public fork of `panaversity/learn-mcp`, renamed. Submission is not affected.
- **Proposed fix:** say "your clone of the bootcamp repo (`learn-mcp` unless you renamed your fork)".

## 2. "Done" for Step 00 is not defined

- **Status:** Open
- **Where:** `step-00-readiness-check/README.md`.
- **Problem:** the bootcamp-wide rule is "done when deployed and working in Claude and ChatGPT", but Step 00 deploys nothing.
- **Proposed fix:** one line in Step 00: "This step is done when `step-00-done` is pushed. The deploy rule starts at Step 01."

## 3. Vendored skills still teach `McpAgent` and the v1 SDK

- **Status:** Open
- **Where:** `.claude/skills/build-mcp-server/SKILL.md` (Phase 4 recommends `@modelcontextprotocol/sdk`) and `references/deploy-cloudflare-workers.md` (uses `McpAgent`).
- **Problem:** every step prompt starts with "Use the build-mcp-server skill", and the skill contradicts the prompt. AGENTS.md already notes the `McpAgent` part, but not the v1 package recommendation.
- **Evidence:** vendored from Anthropic's `mcp-server-dev` at commit `6985b2d` (2026-11-24); Cloudflare's handler page (modified 2026-10-27) calls `McpAgent` deprecated and imports `McpServer` from `@modelcontextprotocol/server`.
- **Proposed fix:** keep the vendored files unchanged, and add one sentence to each step's first prompt: "Where the skill and this prompt disagree (SDK package, McpAgent), follow this prompt."

## 4. "Never commit or push" is an instruction, not a permission

- **Status:** Open
- **Where:** root `README.md`, "How we work".
- **Problem:** if `gh` or git credentials are signed in on the machine, Claude can push. Only the instruction stops it. The README says "a rule in a prompt is not a permission" but gives no concrete check.
- **Proposed fix:** add a Step 00 check: run `gh auth status` and know what it means, or approve git commands one at a time.
