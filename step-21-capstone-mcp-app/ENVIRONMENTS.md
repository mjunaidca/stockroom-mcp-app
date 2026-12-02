# Stockroom Inventory: environments

Where Stockroom Inventory runs, and what each environment is connected to.

## The rule

**One codebase, configuration per environment.** The code never asks which environment it is in; only bindings, plain settings and secrets differ. Ids and settings live in `wrangler.jsonc` (the top level is production and what `npm run dev` uses; staging is the `env.staging` block). Secrets live in Cloudflare, set with `npx wrangler secret put`. Cloudflare does not let an environment inherit bindings, so staging lists every one itself: if one is missing, the deploy fails instead of borrowing production's.

**Never point at a step 20 resource.** Stockroom Inventory is a new product. No binding, id, database, queue, Hyperdrive config or Stripe object here may be a `stockroom-mcp*` one from step 20, which is still graded from its own live URL. Until a resource is created, its id in `wrangler.jsonc` is a `REPLACE_AFTER_...` placeholder, so a deploy fails loudly instead of reaching the wrong thing.

## The three environments

| | local | staging | production |
|---|---|---|---|
| Runs | your laptop, `npm run dev` | Cloudflare, `npm run deploy:staging` (also plain `npm run deploy`) | Cloudflare, `npm run deploy:production` |
| Worker | local (workerd) | `stockroom-inventory-staging` | `stockroom-inventory` |
| URL | `http://localhost:8787` | `https://stockroom-inventory-staging.<subdomain>.workers.dev` | `https://stockroom-inventory.<subdomain>.workers.dev` |
| `BETTER_AUTH_URL` (token issuer and MCP resource) | `.dev.vars` | `env.staging.vars` | top-level `vars` |
| Sign-in database (D1, binding `DB`) | local D1 (`npm run db:migrate:local`) | `stockroom-inventory-staging-auth` | `stockroom-inventory-auth` |
| Business database (Neon) | local Postgres `stockroom_step21_dev` (owner address in `.env`) | Neon project `stockroom-inventory`, branch `staging` (owner address in `.env.staging`) | Neon project `stockroom-inventory`, branch `main` (owner address in `.env.neon`) |
| Hyperdrive (binding `HYPERDRIVE`) | `localConnectionString`, as `stockroom_app` | its own config on the `staging` branch | its own config on the `main` branch |
| Import queue (binding `IMPORTS`) | local | `stockroom-inventory-staging-imports` + `stockroom-inventory-staging-imports-dlq` | `stockroom-inventory-imports` + `stockroom-inventory-imports-dlq` |
| Rate limits (`MCP_CALLS`, `WRITE_CALLS`) | local | namespaces `2111`, `2113` | namespaces `2101`, `2103` |
| Secrets | `.dev.vars` | its own `BETTER_AUTH_SECRET`, `CONFIRM_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (`--env staging`) | its own four; never re-put `BETTER_AUTH_SECRET` (it encrypts the signing keys in D1) |
| Stripe | test mode, `stripe listen` for webhooks | test mode, its own webhook endpoint | test mode, its own webhook endpoint |
| Data | demo companies (`npm run db:seed`) | demo and test companies only, never a customer row | real companies |
| Connector | MCP Inspector, Claude Code for evals | a separate connector pointed at the staging URL, for testing | "Stockroom Inventory" in Claude and ChatGPT |

Every Hyperdrive config is created with `--caching-disabled`, from the branch's **direct** address (not `-pooler`), as the connector role `stockroom_app` (which has no `BYPASSRLS`). Caching must stay off: the company is set with `set_config` inside the transaction, so a cached answer could reach another company. Roles belong to a Neon branch, so each branch gets its own `stockroom_app` login: `npm run db:app-role:neon` for `main`, `npm run db:app-role:staging` for `staging`. Each writes the connector's address back into its own env file, and that address is what you give `npx wrangler hyperdrive create`.

The queue settings are the same in both environments: batches of up to 5 messages, 5 retries 30 seconds apart, then the DLQ; at most 3 consumer runs at once, so one big import can't flood the Neon connections every company shares.

## Stripe

All environments use **one Stripe test account**, the same one step 20 uses, but Stockroom Inventory has its own objects in it, so the two products never touch:

- the product **"Stockroom Inventory"**, $79 a month, whose price is found by the lookup key `stockroom_inventory_monthly` (step 20's prices have other keys);
- its own customer-portal configuration, tagged with the metadata `stockroom: inventory-plans`;
- one webhook endpoint per environment, each with its own signing secret.

`npm run stripe:setup` (`scripts/stripe-setup.ts`) creates or finds the product, price and portal configuration and prints the ids for `STRIPE_PRICE_INVENTORY` and `STRIPE_PORTAL_CONFIG` in `wrangler.jsonc`. It refuses anything but a test key. With `-- --webhook https://<server>/api/stripe/webhook` it also creates that server's endpoint and prints only the new signing secret, for a pipe straight into Wrangler:

```bash
npm run -s stripe:setup -- --webhook https://stockroom-inventory-staging.<subdomain>.workers.dev/api/stripe/webhook \
  | npx wrangler secret put STRIPE_WEBHOOK_SECRET --env staging
```

`BILLING_UPSELL` is `"on"` in both environments. `"off"` keeps every plan check but never shows plans or upgrade links (DISTRIBUTION.md).

## Rules that keep rollbacks safe

- Neon and D1 migrations stay **additive** (add tables, columns and indexes; drop or rename only in a later release), so the previous code version still works on the new schema and a code rollback never needs a schema rollback.
- Migrations run before the deploy, staging first (RELEASE.md).
- There are no Durable Objects, so there is no migration tag history to keep in step.

## Not covered here

The release pipeline and rollback: RELEASE.md. What is logged and where: OBSERVABILITY.md.
