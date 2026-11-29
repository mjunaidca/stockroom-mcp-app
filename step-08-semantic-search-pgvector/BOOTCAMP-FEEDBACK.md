# Bootcamp feedback: Step 08

Issue-ready findings for panaversity/learn-mcp.

## 1. Prompt 1 still puts the connection string in `.dev.vars` and ignores the dedicated tier

- **Status:** open
- **Where:** step-08-semantic-search-pgvector/README.md, prompt 1 (same problem as step 07 feedback #1)
- **Problem:** the prompt says to point "the connection string in .dev.vars and as a secret" at the new branch. From step 06 the Worker has no connection string: it uses the Hyperdrive binding, and the owner address lives in a file only the db scripts read. It also says nothing about step 7's dedicated-tier database, which needs its own branch (or a decision not to branch it), its own Hyperdrive config and the same pgvector migration. And it only renames the Worker, while the D1 name, scripts, server name and BETTER_AUTH_URL carry the step number too.
- **Proposed fix:** "Create a Neon branch step-08 from step-07 for the shared tier and one for each dedicated company's project, run the connector-role script on each, and create a Hyperdrive config (caching disabled) per database. Rename every step-07 name."

## 2. `products` has no description to embed, and the sample catalog has nothing cold

- **Status:** open
- **Where:** step-08-semantic-search-pgvector/README.md, "What you will build" and prompts 3 and 5
- **Problem:** prompt 3 asks to add "a description embedding column to products", but the step 5 schema's `products` has only `sku`, `name`, `category_id` and `list_price`. There is no text to embed beyond the name. The example query "something for keeping vaccines cold" also has no match in the grocery catalog the bootcamp seeds (atta, daal, ghee, detergent).
- **Proposed fix:** "add a `description` column and its `description_embedding vector(1024)` to products, and write a one-sentence description for each seeded product", and use an example that fits the catalog (for example "something to wash greasy pans").

## 3. Adding the AI binding makes every test run call Cloudflare

- **Status:** open
- **Where:** step-08-semantic-search-pgvector/README.md, prompt 4 ("a deterministic test embedder ... so unit tests and CI need no network")
- **Problem:** a Workers AI binding is always remote. Once `"ai"` is in wrangler.jsonc, `@cloudflare/vitest-plugin` opens a remote connection for it at the start of every test file, even when no test calls the model. So tests need a wrangler login and the network, and CI fails, even with a perfect test embedder.
- **Evidence:** `@cloudflare/vitest-plugin` 1.9.2 prints "Establishing remote connection..." per file and warns "AI bindings always access remote resources". Its options include `remoteBindings` (default true).
- **Proposed fix:** add to the prompt: "set `remoteBindings: false` in cloudflareTest() and `"remote": true` on the ai binding, and select the test embedder with a var set in vitest.config.ts".

## 4. Naming the Workers AI token CLOUDFLARE_API_TOKEN breaks deploys

- **Status:** open
- **Where:** step-08-semantic-search-pgvector/README.md, prompt 4 and the book's field guide F4 (which reaches bge-m3 from scripts through the REST API with a token)
- **Problem:** Wrangler reads `.env` in the project folder, and `CLOUDFLARE_API_TOKEN` there replaces the learner's OAuth login. A token made from the "Workers AI" template can't manage Workers, so `wrangler secret put` and `wrangler deploy` fail with "No access to the specified resource", far from the change that caused it.
- **Evidence:** Wrangler 4.168.0, `secret put` error on `/accounts/<id>/workers/scripts/learn-mcp-step-08/secrets`; works after renaming the variable.
- **Proposed fix:** tell learners to name it something Wrangler doesn't read, such as `WORKERS_AI_API_TOKEN`.
