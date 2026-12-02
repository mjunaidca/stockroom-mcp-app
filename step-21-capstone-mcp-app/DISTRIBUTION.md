# Stockroom Inventory: distribution

**Directory listing is out of scope for v1** (SPEC.md section 10). Stockroom Inventory reaches customers as a **custom connector**: a company admin adds `https://stockroom-inventory.<subdomain>.workers.dev/mcp` in Claude or ChatGPT, signs in, picks the company and approves the scopes. Nobody finds it by browsing a directory, and there is no directory review.

## What a listing would need later

Listing in Claude's Connectors Directory or ChatGPT's plugin directory is a separate decision. When it is made, these are the pieces, and where each one stands:

| Need | Where it stands |
|---|---|
| A public privacy policy | `public/privacy.html` exists, served at `/privacy.html`; it is marked a draft and must be reviewed for this product before a submission |
| Public terms of service | `public/terms.html` exists, served at `/terms.html`; also a draft |
| No upsells in a directory that forbids them (ChatGPT's) | Deploy a listing profile with `BILLING_UPSELL` set to `"off"` in `wrangler.jsonc`: every plan check still applies, but plans and upgrade links are never shown (`upsellOn` in `src/platform/billing/links.ts`) |
| Every tool annotated and bounded | Already checked on every push by `test/contract.test.ts` (titles, all four annotations, a limit on every input, confirmations on destructive tools) |
| OAuth that a directory client can use without a client secret | Already in place: Better Auth with Client ID Metadata Documents, allowlisted to claude.ai and chatgpt.com (`src/platform/auth/client-allowlist.ts`) |
| Links that widgets open | Two widgets call `ui/open-link`, and both links go to the Worker's own origin (`BETTER_AUTH_URL`): the PO card opens the printable PO, `/po/<number>?company=<id>` (`printUrl`, `src/inventory/purchasing/queries.ts`), and the plan-usage widget opens `/billing?company=<id>` (`billingPageUrl` in `src/platform/billing/links.ts`). A directory that asks for allowed link URIs would list only that origin |
| Test account and test cases for reviewers | Not made yet: a reviewer company with demo inventory (`npm run db:seed`) and written cases from the eval set |
| Screenshots, description, support contact | Not made yet |

Until then, each customer is onboarded by hand: an admin adds the connector by URL, and the setup fee and any Enterprise plan are invoiced by hand (SPEC.md 7.2).
