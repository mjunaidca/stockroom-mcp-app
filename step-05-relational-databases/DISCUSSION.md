# Step 05 discussion: what I asked and what I learned

My questions while building this step, with the answers, in the order I asked them. Code quotes are from `src/` in this folder.

## 1. Where should the sign-in data live? (2026-11-28)

**Options.** A: keep auth in D1 and put the sales data in Neon (the bootcamp's way). B: move auth into Neon, so one Postgres holds everything.

**I chose A.** Step 07 gives enterprise companies their own Neon database, and something outside those databases has to say which company lives where: a small "control plane", which is what the auth database in D1 already is. Step 06 also connects to Neon as a limited role under row-level security, and auth tables mixed into that database would need to sit outside those rules. The price: `org_id` in Neon can't be a real foreign key to D1's `organization` table, so the app keeps the two in step.

## 2. The plan (prompt 2, 2026-11-28)

Written by Claude while I was away. These are the choices it made, for me to review.

- **Driver: `pg` (node-postgres) 8.23.1.** Neon's own Workers guide (updated 2026-11-16) recommends Hyperdrive with a native driver such as `pg`, and says not to use the Neon serverless driver with Hyperdrive. Step 06 adds Hyperdrive, so with `pg` now, Step 06 only changes the connection string (`env.HYPERDRIVE.connectionString`). `pg` also talks to any Postgres, so the same code runs against a local Postgres in tests. It needs interactive transactions too (`BEGIN`, `set_config` per transaction in Step 06), which the serverless driver's HTTP mode doesn't give. The cost: without Hyperdrive, each tool call opens a new TCP and TLS connection to Neon, which is slower than HTTP. That is fine for Step 05 and fixed by Step 06.
- **Migration runner: our own `db/migrate.ts`, about 100 lines,** instead of a tool like node-pg-migrate, dbmate or drizzle-kit. Plain numbered `.sql` files, each applied once, in order, inside a transaction, and recorded in `public.schema_migrations` with a checksum. An advisory lock stops two runs at once, and a file edited after it ran stops the runner ("fix forward"). It runs in Node on my computer, never in the Worker, because a Worker shouldn't hold the rights to change the schema.
- **Migration files in `db/migrations/`,** separate from the D1 auth migrations in `migrations/`, so `wrangler d1 migrations apply` and the Neon runner never pick up each other's files.
- **Neon branches:** `step-05` from the default branch is what the deployed Worker uses. `dev` from `step-05` is for trying migrations. Claude can't create them: the Neon connector in this Claude session belongs to Panaversity's production organizations, so Claude didn't use it and it should never be used for bootcamp work. I create both in my bootcamp Neon account.
- **Until then, a local Postgres 17** (Homebrew, databases `stockroom_dev` and `stockroom_test`). The tests always use `stockroom_test`, rebuilt from the migrations on every run, so they never touch Neon. That is also normal practice: tests against a real Postgres that the test run owns.
- **Notes removed:** the notes tools, the note:// resources, the summarize_notes prompt and the KV binding are gone, as the README asks. `list_company_members` stays. So Step 05 needs no KV namespace.

## 3. Choices made while building (prompts 3 to 6)

- **A demo company owns the sample data.** The migrations load it under `org_id = 'demo-company'`, which is not a real Better Auth organization, so nobody can sign in to it. `npm run db:seed -- <company-id>` copies it into my company. It refuses if the company already has data, so it can't double the numbers.
- **Surrogate keys plus unique business keys.** Each table has a numeric id for joins (`customer_id`, ...), with `org_id` in front, and the business's own identifier (email, SKU, order number) is `UNIQUE` per company.
- **How the messy values were settled:** a customer's name and city are the ones on most of their orders; a product's name is its most common spelling; a category's buyer and a product's list price come from the latest sale. Each rule is a comment in the migration that applies it.
- **The two-product cells were split, not dropped:** that is why the normalized revenue is 455,550 PKR higher than what a naive spreadsheet report gives.
- **Ten questions:** monthly_revenue, top_products, best_customers, revenue_by_category, revenue_by_city, average_order_value, repeat_customers, lapsed_customers (no order for over 60 days), unsold_products, price_changes. Each one takes `from`, `to` and `limit`, and always the company as `$1`.
- **Every read runs in `BEGIN READ ONLY` with a 5-second statement timeout.** The tools can't write even if the SQL were wrong. A read-only database role is the stronger version, and it comes with roles and row-level security in Step 06.
- **One bug found in testing:** on Workers, `pg` reports "This socket has been closed" after `client.end()`. A `Client` with no error listener turns that into an unhandled rejection, so `src/db.ts` listens and ignores it only while closing.
