# Evals

Two question sets live here.

- `retrieval.json` (step 08): does search find the right policy passage? `npm run eval:retrieval`, free, runs in CI.
- `cases.json` (step 17): does a real model choose the right tool for 30 realistic requests? `npm run evals`, by hand on your laptop, before a deploy that changes a tool's wording (the contract test, `test/contract.test.ts`, fails when that happens). It uses your Claude subscription, so it is not run in CI.

## How the tool-choice eval runs

`evals/run.ts` runs Claude Code headless (`claude -p`) with only the Stockroom server attached, its coding tools off and a short neutral system prompt (`system-prompt.md`), against the **local** server. Each case runs 3 times and passes if at least 2 runs choose right. Conversations (cases 21 to 30) continue the same session turn by turn. The report goes to `results/<date>-<model>.md`.

## One-time setup (local)

1. `npm run dev` (the local server on http://localhost:8787).
2. A local account (the eval account `eval@stockroom.test`, or whichever account you sign in with in step 3; its company is the one the eval sees) (password `correct-horse-battery`, the same test password as `test/users.ts`; local only) with the demo sales copied in (`npm run db:seed -- <its company id>`) and the alpha policies (`npm run embed -- <its company id> --policies alpha`).
3. Sign Claude Code in to the local server once, from this folder:
   ```bash
   claude mcp add --scope local --transport http stockroom http://localhost:8787/mcp
   claude mcp login stockroom
   ```
   The browser opens the local sign-in and consent pages; sign in as the eval account. Claude Code keeps the token for that URL and refreshes it.

Then `npm run evals` (or `npm run evals -- --case 01-whats-new --runs 1` to try one).
