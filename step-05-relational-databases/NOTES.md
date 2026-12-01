Live MCP URL: https://learn-mcp-step-05.mjunaidca.workers.dev/mcp

> **Retired on 2026-12-01.** The `learn-mcp-step-05` Worker and its auth database `learn-mcp-step-05-auth` were deleted because the Cloudflare free plan allows 10 D1 databases and one auth database per step had reached that limit (decision in step 18's DISCUSSION.md). The URL above no longer answers. The D1 export is kept off the repo, on Muhammad's laptop, at `~/stockroom-backups/d1-2026-12-01/learn-mcp-step-05-auth.sql` (it holds accounts, so it is not committed). Everything this step built still runs on the live server `https://stockroom-mcp.mjunaidca.workers.dev/mcp` (steps 13 to 20 ship there), and this step's code is unchanged at its `step-05-done` tag.

# Step 05 notes: sales data on Neon Postgres

The Step 04 server (OAuth sign-in with Better Auth on D1, companies and roles), with its business data moved to Postgres on Neon: a sales schema normalized from a flat spreadsheet to 3NF, behind three read-only tools. Auth stays in D1. The KV notes tools, resources and prompt of steps 2 to 4 are gone, and so is the KV binding.


## In my words

_Drafted by Claude from our sessions, at Muhammad's request (2026-12-02); edit any line you'd say differently._

**Done when:** the server answers business questions from a real sales database on Neon, designed from a flat sheet up to third normal form, with read-only schema tools.

**What I learned:**
- Normalising (1NF to 3NF) removes repeated data so one fact lives in one place and can't disagree with itself.
- Business data moved from KV to Postgres because questions need joins and totals, which SQL does well.
- Read-only transactions make sure a reporting tool can never change data, whatever SQL runs.

## Progress

- Prompt 1 (2026-11-28): copied Step 04's source and config, leaving out the bootcamp README, my per-step files, screenshots, `node_modules/`, `.wrangler/`, `dist/` and `.dev.vars`. Renamed the Worker, npm package (and description), D1 database name, scripts, `McpServer` name and CIMD User-Agent to `learn-mcp-step-05`, and `BETTER_AUTH_URL` to the step-05 address. The copied D1 and KV ids were Step 04's, so they are now placeholder zeros until this step gets its own. A new `.dev.vars` with a fresh `BETTER_AUTH_SECRET` (git ignores it). `npm install`, `npm run typecheck`, `npm run build` and `npm test` (36 tests) pass with pins unchanged.
- Decision (2026-11-28): auth stays in D1, sales data goes to Neon (option A, see DISCUSSION.md).
- Prompts 2 to 6 (2026-11-28), built while I was away and checked against a local Postgres 17, because my bootcamp Neon project didn't exist yet: plan, `pg` driver, migration runner, four migrations (flat, 1NF, 2NF, 3NF), demo seed script, three tools, tests. 31 tests pass (`npm test`), typecheck and build pass.
- Prompt 7 (2026-11-29): Neon project (database `temp`, us-east-2) migrated with the direct address; D1 `learn-mcp-step-05-auth` created and migrated; secrets set (the Worker uses the pooled address); deployed as version 6ae2925a. Next: sign in, seed my company, test in both clients.

## What is where

| Path | What it is |
| --- | --- |
| `db/migrations/0001_staging_flat_sales.sql` | The flat spreadsheet, loaded as it arrived (324 rows, 170 orders, all text) into `staging.flat_sales` |
| `db/migrations/0002_first_normal_form.sql` | 1NF: one product per row, real types (`staging.order_lines_1nf`, 330 rows) |
| `db/migrations/0003_second_normal_form.sql` | 2NF: orders, products and order items split apart (`staging.*_2nf`) |
| `db/migrations/0004_third_normal_form.sql` | 3NF: the five tables the tools use, with constraints and the tenant keys |
| `db/migrate.ts` | The migration runner (runs in Node on my computer) |
| `db/generate-flat-sales.ts` | Writes 0001 from a fixed random seed. Only rerun before 0001 is applied anywhere |
| `db/demo.ts`, `db/seed.ts` | The demo company and the script that copies its data into my company |
| `db/anomalies.sql` | The update, insert and delete anomalies, as queries I can run |
| `src/db.ts` | The one way the Worker reads Postgres: a read-only transaction per call |
| `src/sales.ts` | The fixed SQL behind the three tools |
| `test/global-setup.ts` | Rebuilds the local `stockroom_test` database from the migrations before the tests |

## How to run it locally

Postgres 17 from Homebrew, with two databases, `stockroom_dev` and `stockroom_test`:

```bash
LC_ALL=en_US.UTF-8 /opt/homebrew/opt/postgresql@17/bin/pg_ctl -D /opt/homebrew/var/postgresql@17 -l /tmp/pg.log start
createdb stockroom_dev && createdb stockroom_test   # once
npm run db:migrate                  # applies db/migrations to DATABASE_URL in .dev.vars
npm run db:migrate -- status        # lists applied and pending files
npm test                            # rebuilds stockroom_test, then 31 tests
npm run dev                         # the Worker on :8787 (stop the Step 04 dev server first)
```

`LC_ALL` matters: without a locale, Postgres on this Mac refuses to start ("postmaster became multithreaded during startup").

`.dev.vars` points `DATABASE_URL` at the local `stockroom_dev`. To work on the Neon dev branch instead, put that branch's connection string there.

## The design, one normal form at a time

### The flat spreadsheet and its anomalies (0001)

A distributor's year of sales as one sheet: one row per order line, with the customer's name, email and city and the product's name, category, category buyer and price repeated on every row. Everything is text, because that is what an export gives you. Planted in it, like real data entry:

| Problem | In the data | Kind |
| --- | --- | --- |
| Al-Noor Mart is also "Al Noor Mart", and on 6 rows its city is Hyderabad, not Karachi | 44 rows, 4 combinations | update anomaly |
| Lahore Fresh's city typed "Lahroe" | 6 of 42 rows | update anomaly |
| Beverages buyer changed to Kamran Shah in September; old rows still say Hira Malik | 39 + 19 rows | update anomaly |
| "Basmati Rice 5 kg" and "Basmati Rice 5kg" for one SKU | 5 + 16 rows | update anomaly |
| No way to record Green Tea before its first sale | needs a fake order row | insert anomaly |
| Saffron sold once (SO-1117): cancel the order and saffron is gone | 1 row | delete anomaly |
| Six rows hold two products in one cell, such as `DAAL-MSR-1; SPC-HLD-200`, `32; 9` | 6 rows | breaks 1NF |
| Canola oil 2,450 PKR until 31 May, 2,690 from 1 June | 2 prices | not a mistake: the copy we keep |

`db/anomalies.sql` shows each one with a query; the insert and delete cases run inside `BEGIN ... ROLLBACK`.

### First normal form (0002)

**Rule:** each cell holds one value, and there are no repeating groups.
**Breaks it:** the six "A; B" rows (`product_sku`, `product_name`, `category`, `category_buyer`, `unit_price`, `quantity` hold lists).
**Fix:** `unnest()` over all six lists side by side turns each into two rows; values get real types (`date`, `numeric(12,2)`, `integer`). The key of an order line is `(org_id, order_number, product_sku)`. 324 rows become 330.

### Second normal form (0003)

**Rule:** with a key of several columns, every other column depends on the whole key.
**Breaks it:** `order_date` and all `customer_*` columns depend on `order_number` alone; `product_name`, `category` and `category_buyer` depend on `product_sku` alone. Only `quantity` and `unit_price` depend on the whole key.
**Fix:** `orders_2nf` (one row per order), `products_2nf` (one row per SKU), `order_items_2nf` (the line). Choosing one row per SKU forced a decision the flat file never made: the product's name is the spelling used most often, and the buyer is the latest one.

### Third normal form (0004)

**Rule:** no column depends on another column that isn't the key.
**Breaks it:** in `orders_2nf`, `customer_name` and `customer_city` depend on `customer_email`, not on the order. In `products_2nf`, `category_buyer` depends on `category`, not on the product.
**Fix:** `customers` and `categories` become tables. A customer's name and city are the ones on most of their orders (ties go to the latest), so Al-Noor Mart ends up as "Al-Noor Mart, Karachi" and Lahore Fresh as "Lahore, not Lahroe".

### The copy we keep on purpose

`order_items.unit_price` repeats what looks like `products.list_price`, which strict 3NF would forbid. It stays because it is a different fact: the price agreed on that order. When canola oil went up on 1 June, `list_price` became 2,690, but the March orders must still say 2,450, or last quarter's revenue would change by itself. `price_changes` shows this.

### Tenancy in the keys (book lesson 19.7)

Every table has `org_id`, and `org_id` is the first column of every primary key and every foreign key, for example `PRIMARY KEY (org_id, order_id)` and `FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)`. So an order can only point at a customer of the same company. A test proves Postgres refuses the cross-company row even with a correct `customer_id`. The business identifiers are unique per company: `UNIQUE (org_id, email)`, `UNIQUE (org_id, sku)`, `UNIQUE (org_id, order_number)`.

Other constraints: `NOT NULL` everywhere, `CHECK` on quantities (1 to 100,000), prices (list price above 0), SKU and order-number shapes, lower-case emails and name lengths. `ON DELETE CASCADE` only from an order to its items.

### ER diagram

```mermaid
erDiagram
    categories ||--o{ products : "groups"
    customers ||--o{ orders : "places"
    orders ||--|{ order_items : "has"
    products ||--o{ order_items : "sold as"

    categories {
        text org_id PK
        integer category_id PK
        text name UK "unique per company"
        text buyer
    }
    products {
        text org_id PK
        integer product_id PK
        text sku UK "unique per company"
        text name
        integer category_id FK
        numeric list_price "today's price"
    }
    customers {
        text org_id PK
        integer customer_id PK
        text email UK "unique per company, lower case"
        text name
        text city
    }
    orders {
        text org_id PK
        integer order_id PK
        text order_number UK "unique per company"
        integer customer_id FK
        date order_date
    }
    order_items {
        text org_id PK
        integer order_id PK
        integer product_id PK
        integer quantity
        numeric unit_price "price charged, kept on purpose"
    }
```

Every foreign key also includes `org_id`, which the diagram can't show.

## The tools

All three are read-only (`readOnlyHint: true`), run fixed SQL with parameters, and read only the caller's company. The company comes from the token, never from input.

| Tool | Input | What it does |
| --- | --- | --- |
| `describe_schema` | `include_staging` (default false) | Tables, columns, keys, checks and this company's row counts, read from Postgres's own catalog |
| `answer_business_question` | `question` (one of 10), `from`, `to`, `limit` (1 to 50) | monthly_revenue, top_products, best_customers, revenue_by_category, revenue_by_city, average_order_value, repeat_customers, lapsed_customers, unsold_products, price_changes |
| `compare_designs` | `comparison` (one of 4) | customer_details, product_names, category_buyers, revenue_by_product: the flat file against the 3NF tables. The flat revenue report comes to 8,269,120 PKR against 8,724,670, because it has to skip the six two-product rows |
| `list_company_members` | none | Unchanged from Step 04, admin only |

Each call opens one connection, runs `BEGIN READ ONLY` with a 5-second `statement_timeout`, and closes. Even a wrong query couldn't write.

## Deploy (prompt 7, still to do)

1. In my bootcamp Neon account, create the project, then a branch `step-05` from the default branch and a branch `dev` from `step-05`.
2. Put the `step-05` branch's connection string in `.env.neon` (git ignores it) as `DATABASE_URL=...`, then run `npm run db:migrate:neon`.
3. Run `npx wrangler d1 create learn-mcp-step-05-auth`, answer **No** to "add it on your behalf", and paste the id into `wrangler.jsonc`. Then run `npm run db:migrate:remote`.
4. Set the secrets: `npx wrangler secret put BETTER_AUTH_SECRET` (a new one) and `npx wrangler secret put DATABASE_URL` (the `step-05` string).
5. `npm run deploy`, connect, and sign in once. Then find my company id and seed it with `npm run db:seed:neon -- <company-id>` (the command to find the id is at the top of `db/seed.ts`).
6. Point the Claude connector and the ChatGPT app at `https://learn-mcp-step-05.mjunaidca.workers.dev/mcp`.

## Prompts to try in Claude and ChatGPT

1. "Explain how my Stockroom sales database is organized and why it is split into these tables."
2. "What was our revenue each month this year, and which month was best?"
3. "Who are our five best customers, and which city brings in the most revenue?"
4. "Which products did we raise the price of, and what did customers pay before and after?"
5. "Why did the old spreadsheet give Al-Noor Mart two different cities, and how does the new design stop that?"

## Test results

### Claude (2026-11-29, claude.ai, screenshot `claude.png`)

All five prompts worked against the live Neon data, so the Worker reaches Neon in production.

| Prompt | Tool calls | Result |
| --- | --- | --- |
| Explain the schema | `describe_schema` (include_staging) | Five tables, links, `org_id` in every key, the price kept on purpose. It asked why `order_items` has 330 rows and the spreadsheet 324. The answer is the six two-product rows, so I added that to the flat_sales description and redeployed (version b79b92b7) |
| Revenue per month | `answer_business_question` monthly_revenue, 2026-01-01 to 2026-11-29 | September was best (1,385,610 PKR). It read "this year" as from 1 January |
| Best customers, top city | best_customers + revenue_by_city, all time and this year | Al-Noor Mart first (1,308,360), Karachi first (2,731,890). It gave both readings of the period |
| Price rises | price_changes | Canola Oil 5L, 2,450 to 2,690 PKR. It noted, correctly, that the first sale at the new price (2 July) isn't the day the price changed |
| Al-Noor's two cities | `compare_designs` customer_details | Explained the update anomaly and how one customers row stops it. It also said the design guarantees one city, not the right city |

### ChatGPT (2026-11-29, screenshot `chatgpt.png`)

The same Step 05 account was used, and the tools worked. The schema answer used the live row counts (5, 18, 16, 170, 330, 324), the keys and the copy kept on purpose. One thing to watch: its example rows ("Beverages, buyer Ali", "Snacks, Sara", a customer "Karachi Foods") were invented to illustrate. `describe_schema` returns no data rows, so ChatGPT made them up instead of calling answer_business_question. Claude stuck to real values.
