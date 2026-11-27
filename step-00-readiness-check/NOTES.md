# Step 00 notes: readiness check

## Tool versions (checked 2026-11-27, macOS)

| Tool | Version | OK? |
| --- | --- | --- |
| Node.js | v24.18.0 | Yes (24 or later required) |
| npm | 11.16.0 | Yes |
| git | 2.50.1 (Apple Git-155) | Yes |
| Wrangler (via `npx`) | 4.168.0 | Yes |

## The seven checks

| Check | Passed? | What I read |
| --- | --- | --- |
| 1. Git and GitHub | Partly: `step-00-done` and `step-01-done` are committed, tagged and pushed, but by Claude at my request. I still have to do one commit, tag and push myself in GitHub Desktop | |
| 2. The terminal | Yes | |
| 3. Reading TypeScript | Partly: retry question 1 and the 404 return value | 14.4, 14.5, 14.8 |
| 4. HTTP, JSON and APIs | Yes | |
| 5. SQL basics | Skipped: self-assessed as known (step 5 covers SQL in depth) | |
| 6. Keeping secrets safe | Yes (2026-11-27, Step 01): local secrets go in `.dev.vars`, production uses `wrangler secret put`, and the Wrangler login token lives in my home folder, outside the repo | 17.8, field guide F6 |
| 7. Working with Claude in a Claude project | Yes (2026-11-27): built Step 01 in a project thread, prompt by prompt, with `build-mcp-server` | |

## Findings

Things in the bootcamp that are out of date or worth improving, collected as we go. From Step 01 on, findings live in each step's `BOOTCAMP-FEEDBACK.md`, in a form ready to paste into an issue. This step's four are in [BOOTCAMP-FEEDBACK.md](BOOTCAMP-FEEDBACK.md).

1. **Repo name.** The README says "your `learn-mcp` folder". My fork is renamed `stockroom-mcp-app`. It is still a public fork of `panaversity/learn-mcp`, so submission is not affected.
2. **"Done" for Step 00.** Nothing deploys in Step 00, so "done" here means `step-00-done` is pushed. The "deployed and works in Claude and ChatGPT" rule applies from Step 01.
3. **Skills source.** `build-mcp-server`, `build-mcp-app` and `build-mcpb` load from the repo's `.claude/skills/`, vendored from Anthropic's `mcp-server-dev` plugin at commit `6985b2d` (2026-11-24). They match the official copy. Check upstream for changes at each step. Its Cloudflare reference still shows the deprecated `McpAgent`; the steps use `createMcpHandler`.
4. **An instruction is not a permission.** The `gh` CLI on this machine is signed in to my account, so Claude could push. Only the project instruction stops it.
5. **Step 01 SDK package.** Step 01's prompt doesn't name the SDK package. It should say `@modelcontextprotocol/server` v2. Confirmed in Step 01: see `step-01-hello-world/BOOTCAMP-FEEDBACK.md`, entry 1.
