> **To be rewritten for Stockroom Inventory in Prompt I.** This file still describes the step 20 sales assistant (copied with the code in step 21). Its names, resources and threats are out of date: the sales tools, Durable Objects, Workflows, queues, Events, Skills and the dedicated tier were removed in Prompt E. Read SPEC.md and the code, not this file, until it is rewritten.

# Evals

Two question sets live here.

- `retrieval.json` (step 08): does search find the right policy passage? `npm run eval:retrieval`, free, runs in CI.
- `cases.json` (step 17): does a real model choose the right tool for 30 realistic requests? `npm run evals`, before a production deploy that changes a tool's wording (the contract test, `test/contract.test.ts`, fails when that happens). Step 18: CI runs it automatically on a push to `main` when the wording changed and no passing report has that wording yet (`evals/needs-eval.ts`); you can still run it on the laptop and commit the report, and CI then skips it. It uses your Claude subscription (in CI through `CLAUDE_CODE_OAUTH_TOKEN`).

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

## In CI (step 18)

The `eval` job in `.github/workflows/step-18.yml`:

1. `node evals/needs-eval.ts` hashes `test/__snapshots__/tools.json` (everything the model reads). If a committed report in `results/` has that `Tool contract:` and `Verdict: PASS`, or CI already passed it (a cache keyed by the hash), the job stops: nothing to measure.
2. Otherwise it builds a throwaway local server in the job (Postgres service, our migrations, local D1, fresh keys), signs the eval account in **without a browser** with `node evals/ci-signin.ts` (the real OAuth flow as Claude Code's client: sign in, consent, code, token; it also makes Sana a member through a real invitation), seeds the demo sales and alpha policies, and runs `node evals/run.ts --mcp-config <the file ci-signin wrote>`.
3. Every case must pass. The report is kept as the run's `eval-report` artifact. Production waits for this job.

`ci-signin.ts` also works on the laptop against `npm run dev`: it is how you can run the eval without `claude mcp login`.

## Faster runs (step 20)

`--parallel N` (default 3: one lane for the cases that share the order draft, N-1 for the rest). `--parallel 6` roughly halves a full run on a laptop. Past about 8, the Claude subscription's rate limit and the cases that change data (invite, remove, reports) start making results flaky. Two traps seen in step 20: never rebuild (`npm run deploy`, `npm run build`) while an eval runs (Vite restarts the local server under it), and if every case says "needs-auth" while the server answers a direct call, Claude Code has cached a failed sign-in: delete the `stockroom` key from `~/.claude/mcp-needs-auth-cache.json`.
