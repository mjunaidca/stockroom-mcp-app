# Step 09 discussion

Muhammad's questions and decisions for this step, in order, with the why.

## Q. "What is Done when? Point to each file and its purpose, all tools and components" (2026-11-30)

Answered in the thread with a map: front door (`src/index.ts`, `wrangler.jsonc`), auth and tenancy (`src/auth/*`, `src/tenant.ts`, `src/company.ts`, D1 `migrations/`), data (`src/db.ts` forTenant, `src/sales.ts`, `src/orders.ts`, `src/settings.ts`, `db/`), search (`src/embed.ts`, `src/policies.ts`, `src/search.ts`, `src/thresholds.ts`, `policies/`, `evals/`), the 16 tools, and the existing React sign-in pages in `web/` (not chat widgets). Done when comes from the README checklist: a React widget renders in Claude and ChatGPT on the deployed server, only the signed-in company's data, widget-called tools re-check the company, text fallback for clients without screens. Muhammad writes his own sentence.
