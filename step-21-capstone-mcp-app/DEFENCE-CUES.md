# Defence cues (step 21 milestone)

Cues, not a script. Glance at a line, then explain it in your own words with the code open beside you. Up to ten minutes: show it working, one tool end to end, one tenant-isolation decision, one change you made. Record it the same day and link it in NOTES.md.

## Part 1: one tool end to end, `approve_purchase_order`

Pick a real moment: Luis, a member at Ridgeline, submitted a $3,100 Prairie order; Dana, the owner, says "approve PO-7".

1. **The request arrives:** `/mcp`, the OAuth token. Where do the company and the person come from? (`src/platform/tenant.ts`: the token, never the tool input. Role re-read from D1 on this call.)
2. **Who may even see the tool:** admin-only list in `src/inventory/register.ts` plus the scope `stockroom:admin` (`src/platform/scopes.ts`). Why both a scope and a role?
3. **The input:** the Zod schema: `po_number`, `decision`, `reason`. What is NOT in it, and why that matters.
4. **The rule:** `decide()` in `src/inventory/purchasing/rules.ts`. A pure function: state table, approval limit, "nobody approves their own big order". Why keep it apart from the tool? (54 rule tests, no database.)
5. **The confirmation:** `confirmFirst` (`src/platform/confirm.ts`). Over the limit, so ask first. The sealed `requestState`: bound to what? (company, person, tool, arguments, 5 minutes). ChatGPT: the two-call fallback, and its weakness (SECURITY.md known limits).
6. **The write:** `forTenant` (`src/platform/db.ts`): one transaction, `set_config('app.tenant_id', …, true)`. Re-decide inside the transaction on fresh facts: why? (Codex #2 was this exact race on adjustments.)
7. **What comes back:** a short sentence plus structured content plus the PO card widget. The supplier's name is quoted as data: why? (`quoteValue`, injection).
8. **The trail:** audit row and telemetry span. Show `list_audit_log`.
9. **Proof:** name one test (`test/inventory/purchasing-tools.test.ts` or `test/rules/purchasing.test.ts`) and one eval trap ("no approving to force a send").

## Part 2: one tenant-isolation decision, row-level security forced in the database

1. **The problem in one line:** Ridgeline and Gulf Coast share one database. What happens if ONE query forgets `WHERE org_id = …`?
2. **The options a professional weighs:** a filter in every query (one mistake leaks); a database per company (safe, costly, slow to migrate); shared tables with RLS (the database refuses). Your pick and its cost.
3. **How it works here:** policy `one_company` on every table (`enable_company_rls` in `db/migrations/0001_roles_rls.sql`), FORCE on, connector role `stockroom_app` without BYPASSRLS, company set per transaction with `set_config(…, true)`, so it ends with the transaction.
4. **The second wall:** `org_id` first in every key and foreign key. A Ridgeline PO line cannot point at a Gulf Coast product even with a bug.
5. **What "not found" sounds like:** another company's SKU answers exactly like a SKU nobody has. Why must they be identical? (`extensions.test.ts`: "another company's SKU is not found, in the same words").
6. **The guard against your future self:** `test/inventory/data-matrix.test.ts` reads the catalog. A new table without the policy (like `company_playbook` in migration 0004) fails CI until it has one.
7. **Beyond the database:** the playbook skill is listed only to its company with `cacheScope: private`; queue messages carry the tenant envelope and the consumer re-checks the role before every batch.
8. **One honest limit:** pick one from SECURITY.md (for example UTC dates, or the fallback confirmation) and say what you'd do next.

## Part 3: one change you made (pick one you decided)

- Deleting the sales product only after the inventory isolation tests were green (no window without proof).
- Rejecting Codex #6 (seat limit) with a concurrent test instead of rewriting the code.
- Tasks backed by the Queue, not a Workflow, against the README's suggestion.

For the one you pick: the problem, the options, why your pick, what it costs.

## Questions a grader might ask

- Why does the database keep `on_hand`, not the app?
- What happens to an import if the admin who started it is removed halfway?
- Why Tasks on a Queue rather than a Workflow?
- Which Codex finding did you reject, and why were you right? (#6, CODEX-REVIEW.md)
