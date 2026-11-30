# Step 09 discussion

Muhammad's questions and decisions for this step, in order, with the why.

## Q. "What is Done when? Point to each file and its purpose, all tools and components" (2026-11-30)

Answered in the thread with a map: front door (`src/index.ts`, `wrangler.jsonc`), auth and tenancy (`src/auth/*`, `src/tenant.ts`, `src/company.ts`, D1 `migrations/`), data (`src/db.ts` forTenant, `src/sales.ts`, `src/orders.ts`, `src/settings.ts`, `db/`), search (`src/embed.ts`, `src/policies.ts`, `src/search.ts`, `src/thresholds.ts`, `policies/`, `evals/`), the 16 tools, and the existing React sign-in pages in `web/` (not chat widgets). Done when comes from the README checklist: a React widget renders in Claude and ChatGPT on the deployed server, only the signed-in company's data, widget-called tools re-check the company, text fallback for clients without screens. Muhammad writes his own sentence.

## Prompt 2: the widget plan (2026-11-30)

SDK checked: `@modelcontextprotocol/ext-apps` 2.0.4 (latest tag; peers `@modelcontextprotocol/server` ^2, zod ^4.2, React 19). Server: `registerAppTool`, `registerAppResource`, `RESOURCE_MIME_TYPE` (`text/html;profile=mcp-app`), `getUiCapability`. Widget: `useApp`, `ontoolresult`, `callServerTool`, `updateModelContext`, `useHostStyles`, `useAutoResize`. `_meta.ui`: `resourceUri`, `visibility` (model/app), `csp`, `prefersBorder`.

Choices put to Muhammad (my picks in brackets):
1. Delivery: single-file HTML served by the Worker [A] vs scripts loaded from a public URL with CSP.
2. One page per widget [A] vs one app for all three.
3. UI on list_orders/get_sales_summary themselves [A] vs separate render tools (OpenAI's suggestion).
4. Order form: new read-only `open_order_form` whose widget calls `create_order` [A] vs no form, receipt widget only.
5. Submit button is the confirmation until step 16 [A] vs elicitation now.
6. Host styles with our fallback [A] vs fixed own style.
7. Versioned ui:// address from a content hash [A] vs fixed address + reconnect.
Teaching point: the widget only shows what a tool returned, so tenant isolation rides on forTenant; never give a widget a back door.

## Prompt 3 questions (2026-11-30)

1. Why does the build fail (not warn) on an outside script? Muhammad: "it needs domain whitelisting first". Half right: yes, it would need `_meta.ui.csp`; the missing half is that we chose to allow nothing (1A), so it would work locally and break silently in the hosts. Failing the build catches it at the cheapest moment.
2. Why is "same code, same address" a feature? Muhammad: "reuse build". Close: it's the HOST that reuses its cached copy safely; only a real change makes a new address and forces a fresh fetch. The address is a promise: same name, same page.

## Prompt 4: the cross-tenant suite caught the new surface (2026-11-30)

Saw: one failure, `cross-tenant.test.ts` "there are none to guess at": resources/list was no longer empty. Guess: the widget pages. Checked: the list held exactly the widget URIs. Cause: a rule from step 05 ("this server has no resources") stopped being true the moment we added widgets, and the suite noticed. Fix: restate the rule for step 09 (only widget pages, the same for every company, no data in them). A second failure: the leak check found company b's id in the reply to a guessed `note://<b's id>`. Cause: with resources now on, the SDK's "not found" error repeats the URI the caller sent, so it was a's own input echoed back, not b's data. The check now strips the echoed URI and still demands nothing of b's remains.

## Prompt 4 questions (2026-11-30)

1. Why does "Load more" go through the host? Muhammad: "it's a new tool call the agent has to make". Not quite: the model is not involved; the widget asks the host, which forwards over its own signed-in connection. The reason is the token: only the host holds the sign-in, so only it can call our server as the user, and the server re-checks the company.
2. Why was the failing cross-tenant test good? Muhammad: a future addition (mistake or deliberate) breaks it and forces removal or stronger measures. Right.

Q. "Will the agent first get the tool response and then call the resource, so 2 tool calls?" One model tool call (list_orders) plus one host fetch: the host sees `_meta.ui.resourceUri` in tools/list at connect time, the model calls the tool, the HOST does resources/read on the ui:// address (possibly in advance, cached; hence versioned addresses), then draws the page and hands it the result. The model never reads the page; it costs no context.

## Prompt 5: a light chat with invisible text (2026-11-30)

Saw: in the local preview host, light theme, the orders table text was nearly invisible and the header dark. Guessed: the widget thought the theme was dark. Checked in the page: `data-theme="light"`, `color-scheme: light`, yet the text colour was the DARK fallback (#f5f5f4), and the laptop was in dark mode. Cause: the CSS build (Tailwind's Lightning CSS) rewrites `light-dark()` into a `prefers-color-scheme` media query for older browsers, so our fallback followed the DEVICE, not the HOST. Fix: fallbacks keyed on the host's `data-theme`, and the device setting only before the host has said anything. Pattern: test the thing in a stand-in for the real environment before shipping; a unit test on the server could never have seen this.

## Muhammad's challenge after prompt 6 (2026-11-30)

1. "Keeping the overlap for compatibility looks like bad design." Agreed: step 09 is its own Worker; earlier steps keep their own live code, so nothing breaks. Proposed: one owner per job (get_sales_summary owns month/product/customer revenue; answer_business_question keeps the other seven; same SQL underneath).
2. "Two tools, one takes orders and one shows the form? Could the form be prefilled for review?" Two steps are unavoidable (a screen appears only after a tool finishes, so review-before-write needs propose + commit), but his prefill idea is better than the empty form. Options: A prepare_order with optional prefill, create_order kept for no-screen chats (my pick); B keep empty form; C create_order app-only (visibility ["app"]). Waiting for his picks.
- Follow-up: he asked for the full tool list before deciding on 1 (17 tools, three with screens; the only overlap is three of answer_business_question's ten questions). Offered to decide 1 after watching the live routing. On 2 he worried about a third tool confusing the model: clarified A replaces open_order_form (still two order tools), and the confusion risk is real; two remedies, words (nudge) or visibility ["app"] hiding create_order from the model (one door, every order gets a click; chats without screens can't order). My lean moved to prefill + hide. Waiting: "words" or "hide".
- His pick: "words" (2026-11-30): "then it's always human in the loop, and for normal orders I don't want it". Built: prepare_order with pre-fill replaces open_order_form; create_order stays visible for fully specified orders. Idea for step 16 (not built): a risk rule on the server, e.g. orders at or above the company's large-order threshold must go through the form, so the human step is decided by risk, not by wording.
- Open after the live test: which tool Claude chose for 'chart our sales by month' was not confirmed (Worker logs don't record tool names), so the overlap decision (#1) stays open for a later step.
