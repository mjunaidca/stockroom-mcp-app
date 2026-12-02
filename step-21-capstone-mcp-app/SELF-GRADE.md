# Step 21 self-grade (brutal)

Asked for by Muhammad on 2026-12-02: grade the capstone harshly on engineering and on problem solving, then fix everything that doesn't need his hands. Self-grading is biased, so Codex (`gpt-5.6-sol`, review only) graded it independently against the same rubric. Both grades are below, before and after the fixes.

**"Before"** is the state at commit `80ff57c` (pushed and approved to production), plus Codex round 2's fixes for Codex's own grade (it read the working tree). **"After"** is the commit that holds this file.

Rubric: `SUBMITTING.md` section 9 (20 points; passes at 14 with at least 7 of the first 10), the Step 21 README's requirements table and checklist, plus two lenses out of 10 each: **Engineering** (correctness, tenancy, security, tests, simplicity, operability) and **Problem solving** (is the client problem real and evidenced, is the scope right, are the trade-offs justified, would a real distributor pay, does the demo prove the value).

## Claude's grade, before

| Row | Max | Before | Evidence and why points are lost |
| --- | --- | --- | --- |
| Works in Claude | 2 | **0** | No `claude.png`. Everything else points to yes (29/29 eval through a real MCP client, staging smoke test), but the rubric grades the screenshot. *Muhammad only.* |
| Works in ChatGPT | 2 | **0** | No `chatgpt.png`, no manual pass recorded. The fallbacks exist (two-call confirmation, `get_company_playbook`, `check_import`) and are tested, but nobody has used ChatGPT. *Muhammad only.* |
| Builds what the step asks | 2 | **1.5** | Every Core row is built (NOTES.md table). Checklist items missing: screenshots, defence, demo video. |
| Design and code quality | 1 | **0.8** | Clear modules, rules apart from tools, Zod everywhere, annotations pinned by `test/contract.test.ts`. Lost: `purchasing/tools.ts` is over 500 lines; the stock table didn't show cost, so "what does it cost?" had no answer (found by the acceptance run). |
| Security and tenant isolation | 2 | **1.7** | Forced RLS on every table (`test/inventory/data-matrix.test.ts`), cross-tenant suites, two Codex rounds with no leak. Lost: round 2 found the Tasks methods needed only read/write scope (an admin action reachable without the admin scope), a confirmation not bound to the stock it showed, and two unfenced injection paths. |
| NOTES.md | 1 | **0.5** | Complete, but "In my words" is a Claude draft; the rubric asks for his words. *Muhammad only.* |
| **Base** | **10** | **4.5** | **Fails the 7-of-10 gate until the screenshots exist.** |
| Core rows | 3 | **2.8** | All Core rows, each with a test (NOTES.md "The README's requirements, row by row"). |
| Extras justified and simple | 2 | **1.4** | Imports and billing are clearly needed. Skills is justified (the playbook is per-company judgment). **Tasks is weak:** neither claude.ai nor ChatGPT supports it today, so no target client uses it; it is an extension shown for its own sake, which is what this row penalises. |
| Evaluation results | 2 | **1.5** | 29/29 on 3 runs, 5 traps, a contract fingerprint gate in CI. Lost: run only on the local server through Claude Code; no recorded manual pass in claude.ai or ChatGPT. |
| CLIENT.md with acceptance tests | 1 | **0.3** | A research-based composite client and five tests in their words, all PENDING. |
| Architecture and handover | 1 | **0.9** | Diagram, setup for a new client, ENVIRONMENTS, RELEASE with rollback. |
| Demo video | 1 | **0** | *Muhammad only.* |
| **Total** | **20** | **11.4** | **Fail today** (base under 7). With his items delivered well: about 17.5. |

| Lens | Score | The three weakest points |
| --- | --- | --- |
| **Engineering** | **7.5 / 10** | 1. Round 2 found real gaps in new code (task scopes, confirmations bound to stale stock). 2. Known limits left in place: UTC dates for every company, same-second Stripe events. 3. The eval only runs locally; staging has a 4-check smoke test and nothing that exercises a tool. |
| **Problem solving** | **5.5 / 10** | 1. The client is a composite: no real owner said any of it, so the problem is plausible, not evidenced. 2. The five acceptance tests were never run, and the first one asked for a product the demo data didn't have. 3. Value is asserted, not measured: no baseline for how long the Monday order takes today, and no number for what a stock-out costs. |

## Codex's grade, before

Codex, independently, on the same rubric (its full report is in the run log; the scores are copied here unchanged):

| Row | Max | Codex | Claude |
| --- | --- | --- | --- |
| Works in Claude | 2 | 0 | 0 |
| Works in ChatGPT | 2 | 0 | 0 |
| Builds what the step asks | 2 | 1.75 | 1.5 |
| Design and code quality | 1 | 0.75 | 0.8 |
| Security and tenant isolation | 2 | 1.75 | 1.7 |
| NOTES.md | 1 | 0.5 | 0.5 |
| **Base** | **10** | **4.75** | **4.5** |
| Core rows | 3 | 2.75 | 2.8 |
| Extras | 2 | 1.5 | 1.4 |
| Evaluation results | 2 | 1.5 | 1.5 |
| CLIENT.md | 1 | 0.25 | 0.3 |
| Architecture and handover | 1 | 1 | 0.9 |
| Demo video | 1 | 0 | 0 |
| **Total** | **20** | **11.75** | **11.4** |
| Engineering lens | 10 | 7.5 | 7.5 |
| Problem solving lens | 10 | 5.5 | 5.5 |

Codex's verdict: **fail now** (base under 7, and no defence), **about 18/20** if the student-only items are delivered well. No cross-tenant leak, no committed secret.

The two graders agree within half a point everywhere. The grade is held down by evidence only Muhammad can produce (8 of the 20 points need his screenshots, his words, his recordings or a real client), and, among what Claude can fix, by evaluation hygiene, unmeasured value and a few operability gaps.

## What was fixed (ranked by what it does to the grade)

| # | Weakness | Raised by | Fix | Proof |
| --- | --- | --- | --- | --- |
| 1 | CLIENT.md acceptance tests never run; test 1 asked for a product the demo didn't have | both | Ran all five with Claude playing Luis and Dana through real OAuth and real tools; labelled as not a real client; added condenser fan motors to the demo data (and to staging) | `evals/acceptance/2026-12-02-run.md`, CLIENT.md |
| 2 | "What does it cost?" had no answer (found by test 4) | acceptance run | `check_stock` (and the stock table widget) show the preferred supplier's cost and pack; eval case 30 | `30-what-does-it-cost` in the eval |
| 3 | Eval results depended on leftover data (a run after the acceptance tests scored 28/30) | Codex | `npm run evals:reset` rebuilds the local data before a run; case 06 rewritten so it is right on fresh data too | `evals/reset-local.ts`, the new eval report |
| 4 | Value asserted, not measured | both | Outcome events with counts and no content (`reorder_review_shown`, `po_approved` with `waitedHours`), and a "Business outcomes" table in OBSERVABILITY.md tied to CLIENT.md's assumptions | OBSERVABILITY.md, CLIENT.md "What is evidence and what is an assumption" |
| 5 | CLIENT.md read like evidence it doesn't have | Codex | A table of every claim marked evidence or assumption, with how a pilot checks it | CLIENT.md |
| 6 | An import whose batches the queue refused looked "in progress" until it stalled | Codex | Stopped at once with the reason, the person told to rerun, and the month's import slot given back | "the queue refusing an import stops it at once" |
| 7 | Nothing proved which commit is live | Codex | `/version` (commit only), CI deploys with `--var BUILD_SHA`, the smoke test checks it | "/version says which build is live"; `scripts/smoke.ts` |
| 8 | No record of what a commit proved | Codex | CI writes the test counts, tool-contract fingerprint and migrations to the run's summary page | `.github/workflows/step-21.yml` |
| 9 | Seven Codex round 2 findings (task scopes, confirmations bound to stale stock, failed tasks shown as completed, stall detection, three injection paths, invitation compensation) | Codex | All fixed | CODEX-REVIEW.md, round 2 |
| 10 | An expired invitation held a seat | Claude | Counted only while unexpired | "an expired invitation no longer holds a seat" |
| 11 | The Tasks extra serves no target client today | Claude | Not removed (it costs nothing to run); NOTES.md now says so plainly, so the grader weighs the other three extras | NOTES.md extras table |

**Rejected, with reasons:**
- *Long till references collide at 80 characters* (Codex grade #5): they can't; a reference is held to 60 characters, so `till:<reference>` is at most 65. A test pins it ("till references stay whole in the ledger").
- *Mark self-serve billing as a pilot or feature flag* (Codex grade #6): the plan limits and Stripe billing are what let one $79 product serve many companies without a person in the loop; they are already live and tested. Hiding them would make the product less honest, not more.
- *Require 3 clean runs instead of 2 of 3* (Codex grade #2, second half): a model doesn't answer the same way every time, and the report already shows how consistent each case was (29/30 the same every run); 2 of 3 is the bootcamp's rule since step 17.

## After the fixes

Codex graded the repo again, independently, after the fixes above (before the last three changes below). Its score went **down**, from 11.75 to 11.0, and it was right to: it caught that CLIENT.md called acceptance test 3 a pass while the transcript showed the owner's approval never went through the chat's confirmation form. That claim was corrected (test 3 is now **partial**), and Codex's other two cheap findings were fixed after its re-grade:

- **CLIENT.md test 3 corrected** to partial, with what passed and what wasn't shown (the owner approving through the form on her phone); the transcript's header says the same.
- **The eval now judges screens**: a case that names a widget passes only if a right call was to a tool that shows it (`evals/run.ts`), and `test/eval-cases.test.ts` keeps the cases' screens in step with the tool contract.
- **NOTES.md and TESTING.md** counts match the run: 329 tests in 31 files.

| Row | Max | Claude before | Claude after | Codex before | Codex after |
| --- | --- | --- | --- | --- | --- |
| Works in Claude | 2 | 0 | 0 | 0 | 0 |
| Works in ChatGPT | 2 | 0 | 0 | 0 | 0 |
| Builds what the step asks | 2 | 1.5 | 1.5 | 1.75 | 1.5 |
| Design and code quality | 1 | 0.8 | 0.85 | 0.75 | 0.75 |
| Security and tenant isolation | 2 | 1.7 | 1.85 | 1.75 | 1.75 |
| NOTES.md | 1 | 0.5 | 0.5 | 0.5 | 0 |
| **Base** | **10** | **4.5** | **4.7** | **4.75** | **4.0** |
| Core rows | 3 | 2.8 | 2.9 | 2.75 | 2.5 |
| Extras | 2 | 1.4 | 1.4 | 1.5 | 1.25 |
| Evaluation results | 2 | 1.5 | 1.75 | 1.5 | 1.25 |
| CLIENT.md | 1 | 0.3 | 0.5 | 0.25 | 0.5 |
| Architecture and handover | 1 | 0.9 | 1 | 1 | 1 |
| Demo video | 1 | 0 | 0 | 0 | 0 |
| **Total** | **20** | **11.4** | **12.25** | **11.75** | **11.0** |
| If Muhammad's items are delivered well | 20 | 17.5 | 18.5 | 18 | 18 |
| Engineering lens | 10 | 7.5 | 8 | 7.5 | 7 |
| Problem solving lens | 10 | 5.5 | 6 | 5.5 | 4.5 |

**Reading the two graders together.** Codex is harsher on anything that reads like a claim without proof (it gave NOTES.md 0 because "In my words" is a Claude draft, and docked the eval for not judging screens, now fixed). Claude is harsher on scope. Both say the same three things:

1. **Today it fails**, and it fails on evidence only Muhammad can produce: screenshots in both clients (4 points), his own words (1), the demo video (1), a real client (part of CLIENT.md), and the defence (a gate). No amount of code moves the grade past 12.5 without them.
2. **With them it is an 18 out of 20.** The code, isolation and handover are solid; no cross-tenant leak in three Codex passes.
3. **The weakest thinking is the client.** Ridgeline is a composite; demand and value are assumptions (now labelled as such, with how a pilot would check each).

## Still costing points, and who owns each

| Item | Points at stake | Owner |
| --- | --- | --- |
| `claude.png`, three screens chosen from intent | 2 (and part of Core) | Muhammad |
| `chatgpt.png`, the same in ChatGPT | 2 | Muhammad |
| Manual pass in claude.ai, Claude Desktop and ChatGPT, including Dana approving PO over the limit through the form (closes acceptance test 3) | part of Evaluation and CLIENT.md | Muhammad |
| "In my words": his Done-when sentence and three lessons | 1 | Muhammad |
| Demo video (3 minutes) | 1 | Muhammad |
| Defence recording (gate, pass or fail) | the whole step | Muhammad |
| A real owner or a classmate runs the demo and the five tests | part of CLIENT.md and Problem solving | Muhammad |
| **Keep or drop the Tasks extra.** Codex says drop it (no target client supports Tasks); it was added because Muhammad asked for 1 or 2 extensions. Dropping it may gain a quarter point on "extras kept simple"; keeping it shows the extension with a working fallback. | about 0.25 | Muhammad's call |
| Same-second Stripe events applied in arrival order (re-read the subscription from Stripe on every event) | part of Security | Claude, next round (changes every billing test's fake) |
| Dates are UTC for every company (a company time zone in settings) | part of Engineering | Claude, next round |
