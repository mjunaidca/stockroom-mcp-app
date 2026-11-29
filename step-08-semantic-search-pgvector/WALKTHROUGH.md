# Step 08 walkthrough: the problems we solved, in order

One page to rebuild the whole step in your head. Each row is a problem, what would break without the fix, what we built, and how we know it works. Read it top to bottom: each problem only appears because the one above it was solved.

**Client problem:** Stockroom's customers ask policy questions in their own words ("can I give a new customer 15% off?"). An AI answering from memory gives confident, wrong answers that cost money. Stockroom wants each company's own rule, cited, or an honest "not covered".

| # | Problem | What breaks without it | What we built | How we know |
|---|---|---|---|---|
| 1 | Search by words misses meaning ("money off" vs "discount") | Most real questions find nothing | Embeddings: bge-m3 turns text into 1,024 numbers; close meaning = close numbers; pgvector compares them with cosine distance (`<=>`) | "money off for a first-time buyer" vs the 10% rule: 0.695 |
| 2 | A whole policy is too big to cite | Answers point at "the discounts document", nobody can check | One passage per numbered rule, stored with its file and line | Claude cited "Discounts, line 4" |
| 3 | One company must never see another's rules | A leak fails the step, and a real client walks away | Company on the same row as the vector, `WHERE org_id = $1`, forced row-level security, Indus on its own database | Same question: Alpha 10% (policies/alpha), Indus 5% (policies/indus); a planted copy of Alpha inside Indus's database never shows; RLS alone holds with the filter stripped |
| 4 | Two models draw different maps | Distances become meaningless numbers | Every vector stores its model; search reads only the current model's rows; `vector(1024)` refuses other sizes | Tests refuse a 768-number vector |
| 5 | The nearest rule is always *something* | Parking gets answered with a discount rule, with a citation | A threshold; below it, no passage at all, just "not covered" | Parking: Claude and ChatGPT both said not covered |
| 6 | Tests can't call a paid model, and need the network | Every test run needs a login and costs neurons | A word-list test embedder; `remoteBindings: false` | 144 tests offline |
| 7 | Policies change | A developer has to edit files for every change | `add_policy_document` / `remove_policy_document` (admins), loader `--prune`; embed before deleting, replace in one transaction | A failed replace keeps the old version; members refused |
| 8 | "It looked right when I tried it" proves nothing | The next change quietly breaks search, a client finds out | An exam of questions in users' words, run on recorded real bge-m3 vectors in CI | 10/10 found; the threshold sweep shows the safe band |
| 9 | Product codes don't carry meaning | "SPC-HLD-200" got "nothing fits" | Exact SKU match first, meaning after | Test: SKU comes first, matched by code |
| 10 | Large companies make every search slow | Thousands of rules compared one by one | HNSW index plus iterative scan, added only after `EXPLAIN` showed when it matters | 20,000 rows: 174 ms exact, 10 ms with HNSW |
| 11 | The exam was too small (only 2 off-topic questions) | The threshold looked safe but wasn't | 8 more off-topic questions after a live near miss (parking, Indus, 0.493) | The exam then caught 2 failures at 0.5: see "Where we are now" |

## The patterns worth keeping (beyond this step)

- **Retrieve, check the score, then cite or abstain.** Never hand an AI the closest wrong thing.
- **Measure, don't guess.** Thresholds, indexes and hybrid search were all decided by numbers we measured, not by tutorials.
- **Do the slow, failing step before the destroying step.** Embed first, then replace in one transaction.
- **Every way in needs a way out.** Add and remove; load and prune.
- **The exam is only as good as its hardest questions.** Questions in users' words, and plenty that should be refused.

## Where we are now (2026-11-30)

The bigger exam (10 answerable, 10 off-topic) fails 2 off-topic questions at 0.5: "can I claim travel expenses?" scored 0.518 against the return-freight rule, and "do we price-match other supermarkets?" scored 0.509 against the saffron rule. The safe band shrank to 0.525 to 0.55: wrong answers top out at 0.518, right ones start at 0.565. A single similarity number only separates them by about 0.05. That is the honest limit of embeddings alone. Decision (Muhammad, A): threshold 0.54, the middle of that band; the exam passes 20/20. Next experiment: a re-ranker, kept only if the exam shows a wider gap.

## Defence video cues (up to 5 minutes, your own words, no script)

1. **It works (about 1 minute).** Show Claude as Alpha (15% → no, 10%, Discounts line 4) and ChatGPT as Indus (same question → 5%). Then parking → "not covered".
2. **One tool end to end: `search_sales_policy` (about 1.5 minutes).** Question → embed with bge-m3 (before opening the database, and why) → `forTenant` sets the company → nearest 3 for this company and this model → threshold → cite or abstain → the tool description tells the AI to cite and to treat passage text as data.
3. **One tenant-isolation decision (about 1 minute).** Pick one: the company on the same row as the vector (and in the foreign key), or the planted copy of Alpha's rules inside Indus's database that Indus never sees, or row-level security still holding with the filter stripped.
4. **One change you made (about 1 minute).** Pick one: the extra off-topic questions after the live parking near miss and what the exam then caught; or the exact-SKU match after the exam showed SPC-HLD-200 missed; or where the threshold sits and why: a wrong money answer costs more than a "not covered", so the line goes UP to the strict end of the measured safe band (0.5 was strict against 0.45 on the first exam; the bigger exam showed 0.5 lets 0.518 and 0.509 through).
5. **If time is left:** why the test embedder can't measure quality (8/10 on the exam) and why CI uses recorded real vectors instead.
