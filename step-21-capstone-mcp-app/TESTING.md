# Stockroom Inventory: testing

How the tests run, what each layer catches, and what to do when the tool contract changes.

## How to run them

You need a local Postgres 17 with an empty test database, made once:

```bash
createdb stockroom_step21_test
```

Then, from this folder:

```bash
npm test            # build the widgets, then every test through test/run.ts
npm run test:raw    # the same tests, output unfiltered
npm run coverage    # a coverage report in coverage/ (a report to read, not a gate)
```

What happens:

- **`test/global-setup.ts`** runs once, in Node, before any test. It drops and rebuilds the `public` schema of `stockroom_step21_test` from `db/migrations/`, then lets the connector role `stockroom_app` log in. It refuses any database whose name does not end in `_test`, so it can't wipe your dev or Neon data. Set `TEST_OWNER_URL` to use another address (CI does).
- **`vitest.config.ts`** runs every test inside the real Workers runtime (workerd) with the same `wrangler.jsonc` as a deploy, and fixed test values for the secrets (never your `.dev.vars`). The `HYPERDRIVE` binding points at the test database **as `stockroom_app`**, so every tool call in a test runs under row-level security exactly as in production. Stripe is never called: `test/billing-helpers.ts` answers for it.
- **`test/apply-migrations.ts`** applies the D1 migrations (`migrations/`) to the test copy of the auth database.
- **`test/run.ts`** runs Vitest and fails the run on any "uncaught exception" line from the runtime, even if every test passed. Its list of expected lines is empty in step 21: the tests that caused them (the sales assistant's Workflows and Tasks) are gone. A test that causes one on purpose must add it there, with the reason.

## The layers

| Layer | Where | What it catches | Needs a database |
|---|---|---|---|
| **Rules** | `test/rules/` | A wrong answer from a pure function: a reorder quantity, a PO move that should be refused, an adjustment over the limit, a CSV row or formula cell | No |
| **Integration through `/mcp`** | `test/*.test.ts`, `test/inventory/` | A real tool call as a signed-in person going wrong end to end: token, scopes, role, confirmation, write limit, row-level security, the queue consumer, the webhook | Yes |
| **Tenancy** | `test/tenancy/`, `test/inventory/cross-tenant.test.ts`, `test/inventory/data-matrix.test.ts` | One company seeing or changing another's data, by any door | Yes |
| **Tool contract** | `test/contract.test.ts` + `test/__snapshots__/tools.json` | A tool's wording, annotations or input schema changing without anyone noticing | Yes (it lists the tools through `/mcp`) |
| **Boundary** | `test/boundary.test.ts` | A file under `src/platform/` importing product code | No |
| **Behavioural eval** | `evals/` | The model choosing the wrong tool or arguments after wording changes | Runs a local server; see RELEASE.md |

### Rules (no database)

The rules are plain functions in `src/inventory/*/rules.ts`, so they are tested without a database or a request:

- `test/rules/stock.test.ts`: on order, available, needs-reorder, suggested quantity rounded to packs, the reason text, supplier gaps, adjustment limits.
- `test/rules/purchasing.test.ts`: walks the whole PO transition table (only the listed moves exist), who may do what, the approval limit and the self-approval rule, late and expected dates, receiving.
- `test/rules/imports.test.ts`: CSV parsing, headers, formula cells, per-kind row checks, summing sales per (reference, sku).

### Integration

Each test signs a person up, mints a real token and calls tools through `/mcp` (helpers in `test/helpers.ts`, `test/users.ts`; demo inventory from `seedDemo` in `test/inventory/db.ts`). The inventory tests are in `test/inventory/`: `stock-tools`, `purchasing-tools` (including the printable PO), `movements` (the ledger), `imports` (the queue consumer, called directly with messages), `dashboard`, `plans` and `extensions` (Skills over MCP, Tasks for imports, `stock_history`, `list_audit_log`, and the Codex review fixes). The platform tests are at the top of `test/`: `auth`, `scopes`, `confirm`, `injection`, `audit`, `rate-limit`, `telemetry`, `billing`, `billing-attacks`, `hardening`, `company-choice` and `review-fixes`.

### Tenancy

- `test/inventory/data-matrix.test.ts` reads the database's own catalog: every table with `org_id` has forced RLS and exactly the one-company policy, the connector's grants are exactly the pinned list, nobody but a superuser holds TRUNCATE, the connector can't skip policies or change the schema, and with no company set every table is empty. **A new table that skips `enable_company_rls` fails here.**
- `test/inventory/cross-tenant.test.ts` attacks the inventory tables directly as company B.
- `test/tenancy/` covers the tenant context, the helpers and router, company settings and members, and calls every tool from both companies (`test/tenancy/cross-tenant.test.ts`).

## How many

356 tests in 34 files (run on 2026-12-02; a few loop over tools or companies, so the run reports a little more):

| Folder | Files | Cases |
|---|---|---|
| `test/rules/` | 5 | 64 |
| `test/inventory/` | 10 | 120 |
| `test/tenancy/` | 4 | 41 |
| `test/` (platform, contract, boundary, eval cases) | 15 | 121 |

## When the tool contract changes

`test/contract.test.ts` checks every tool (each has a description, all four annotations, a declared output shape, a limit on every input, no company or person ID, and destructive tools that ask first) and compares the full contract (name, title, description, annotations, input schema, widget) with `test/__snapshots__/tools.json`, which holds the 25 tools.

A changed description or schema fails "matches the recorded wording (a change here means: run the eval)" on purpose. Then:

1. Read the snapshot diff: is the change intended?
2. `npm run test:update` records the new wording.
3. Run the behavioural eval (`npm run evals`, see `evals/README.md`) and commit its report with the change. `evals/needs-eval.ts` hashes `tools.json`, and the release pipeline refuses production for a wording with no passing report (RELEASE.md).

## The boundary test

`test/boundary.test.ts` scans every file under `src/platform/` and fails if one imports from outside it. It first proves it found the platform files (so it can't pass by reading nothing), and proves its checker catches a planted import. This is what keeps the platform reusable and every tenancy guard in one place (TENANCY.md section 4).
