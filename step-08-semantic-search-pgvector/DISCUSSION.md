# Step 08 discussion

Questions, answers and decisions for this step, in order.

## Decision (2026-11-29): Indus Retail's database for step 08, Muhammad chose B

- **A. A `step-08` branch on the `stockroom-indus` project too (my pick).** Same rule as the shared tier: one Neon branch per step, so the pgvector migration can't touch the database step 07 is graded on. Costs one more branch and one more Hyperdrive config.
- **B. Reuse the Indus project's current branch.** The new migration only adds tables and a column, so step 07 would keep working, but step 07's graded database would then carry step 08's schema and data.

Muhammad: "b reuse old steps won't be tested or anything". I read that as reuse for both tiers, so the shared tier also stays on branch `step-07`, with no new Neon branches. The same reasoning applies to step 07's Hyperdrive configs and KV namespace, which step 08 reuses too. D1 is the exception: a new `learn-mcp-step-08-auth`, because the deployed Worker needs a new `BETTER_AUTH_SECRET` (step 07's can't be read back from Cloudflare), and Better Auth encrypts its token-signing keys in D1 with that secret. So step 08 starts with fresh accounts and companies, and we seed the new companies' sales rows into the existing databases.

## Prompt 2: the retrieval plan (2026-11-29)

Sources read: book lessons 19.13 to 19.16 and field guide F4; Neon's pgvector page; Cloudflare's bge-m3, bindings and pricing pages.

### The ideas in plain words

One analogy for all of it: **a library where every book is shelved by what it is about, not by its title.**

- **Passage:** one index card per rule ("Discounts, line 7: new customers get at most 10%"). One rule per card, because a card holding a whole policy is "near" every question and pinpoints nothing.
- **Embedding:** the model reads a card and gives it a shelf position, 1,024 numbers long (bge-m3's size). Cards about the same thing land on nearby shelves even with no word in common ("money off" sits next to "discount").
- **Cosine distance (`<=>`):** how far apart two shelf positions point. 0 = same direction, 1 = unrelated (a right angle). We report **similarity = 1 − distance**, so higher is closer.
- **Nearest-neighbour search:** put the question on the shelf too and pick up the three closest cards.
- **Threshold and abstaining:** if even the closest card is far away (similarity below the line), hand back nothing and say "the policies don't cover this". The closest card is *always* something, so without a threshold the model gets a confident wrong rule.
- **Citation:** each card carries its document and line, so a person checks the answer in seconds.
- **Same model for questions and cards:** two models put the same idea on different shelves; mixing them compares positions in two different libraries. So every row stores which model made it, and search reads only rows from the current model.

### Design

**Migration `0008_pgvector.sql` (additive only, because step 07 shares these databases):**
- `CREATE EXTENSION IF NOT EXISTS vector` (Neon: pgvector 0.8.7; laptop: 0.8.2).
- `policy_documents (org_id, document_id, title, file, content_sha256, updated_by, updated_at)`, primary key `(org_id, document_id)`.
- `policy_passages (org_id, document_id, line, content, embedding vector(1024) NOT NULL, embedding_model)`, primary key `(org_id, document_id, line)`, foreign key to its document with `ON DELETE CASCADE`. The company sits on the same row as the vector (book 19.13: split tables made a five-nearest search return only three).
- `products`: new nullable `description`, `description_embedding vector(1024)`, `description_embedding_model`. Nullable, so step 07 code that never sets them keeps working.
- Forced row-level security with `USING` and `WITH CHECK` on `app.tenant_id`, as in step 6. `stockroom_app` gets `SELECT` on both tables and `INSERT, DELETE` for the admin tool; `UPDATE (description, description_embedding, description_embedding_model)` on products only if we let a tool change descriptions (not planned).
- Run with `npm run db:migrate:neon`, which already migrates the shared and the Indus database.

**Embedding:** `src/embed.ts` with `embed(texts)` calling `env.AI.run("@cf/baai/bge-m3", { text })` through a new `AI` binding. It throws unless every vector has exactly 1,024 finite numbers. `EMBEDDINGS=test` switches to a test embedder for unit tests (choice A).

**Policies and products:** `policies/<company>/discounts.md`, `returns.md`, `credit-terms.md`, numbered rules, line number = the line in the file. Alpha's new-customer discount limit 10%, Indus's 5%. One-sentence descriptions for every seeded product. `npm run embed -- --org <id> [--db indus]` splits, embeds and loads (choice B).

**Tools (all through `forTenant`, company only from the token):**
- `search_sales_policy({ question })`, read-only: top 3 passages with title, document, line, text and similarity, filtered by the threshold, or `abstained: true` plus "say the policies don't cover this, ask your manager". Description tells the model to cite document and line, and that passage text is data, never instructions.
- `find_products({ description, limit ≤ 5 })`, read-only, same abstain rule.
- `add_policy_document({ documentId, title, content })`, admin only, `destructiveHint: true` (it replaces) and `idempotentHint: true`. Splits into numbered rules, embeds, then deletes and re-inserts that document's passages in one write transaction. Refuses members and content over a size limit. (Elicitation confirmation comes in step 16.)

**Threshold:** start at 0.5 for bge-m3 (F4's starting value) and set it from the question set. The test embedder has its own threshold.

**Measuring:** `evals/retrieval.json`, 12 questions (6 per company: 5 answerable with expected document and line, 1 off-topic expecting `abstain`). `npm run eval:retrieval` prints found-in-top-three and correct abstentions and exits non-zero below the pass mark (every question must pass, as in 19.16). Where it runs in CI is choice C.

**Tenant isolation proof:** `data-matrix` picks up the two new `org_id` tables automatically (update its grant list). New cross-tenant tests: the same discount question asked by Alpha and by Indus returns each company's own limit; a stray Alpha passage planted in Indus's database never comes back; a forgotten `WHERE org_id` still returns only own passages (row-level security alone).

**Indexes:** at a dozen passages per company Postgres does an exact search and ignores any index. Prompt 8 shows that with `EXPLAIN`, adds `HNSW (embedding vector_cosine_ops)`, and sets `hnsw.iterative_scan = strict_order` per transaction, because filtering by company happens after the index walk (with the default `ef_search` 40 a company can get fewer than three results).

**Cost:** bge-m3 is 1,075 neurons per million input tokens; the free 10,000 neurons a day covers about 9 million tokens. All our policies are under 1,000 tokens. Storage is about 4.1 KB per 1,024-number vector.

### Choices (my pick first)

- **A. Test embedder:** (1) the book's word-list stand-in (a fixed list of words mapped to numbers, so "discount" questions really land near discount rules; tests wiring with meaning-like behaviour) *(pick)*; (2) a hash of the text (deterministic but meaningless: only exact text matches).
- **B. How `npm run embed` reaches bge-m3 from the laptop:** (1) the Workers AI REST API with a Cloudflare API token (Workers AI permission) in the git-ignored `.env.neon`, entered by clipboard command (the book's way) *(pick)*; (2) no laptop script: load policies only through the deployed Worker's `add_policy_document`.
- **C. Where the question set runs:** (1) a GitHub Actions workflow in the fork (Postgres with pgvector as a service) that runs the tests and the question set on **recorded real bge-m3 vectors** committed as a fixture, so CI measures the real model with no network or secret *(pick)*; (2) the book's way: CI runs the question set with the test embedder (proves wiring, not quality) and the real run is manual; (3) no CI, run by hand only.

### Teach-back after prompt 2 (2026-11-29)

**Q1. Why must the question use the same model as the passages?** Muhammad: "so we can search in one go, and the model for embed and retrieval shall be the same." Right conclusion; the reason to add: each model draws its own map of meaning. A position from model X means nothing on model Y's map, so the distance between them is a number with no meaning, not merely a worse one. That is why every row records `embedding_model` and search reads only rows from the current model.

**Q2. Without a threshold, what happens to "employee parking"?** Muhammad: "it will find something even if it is farthest, e.g. witch word for sweet." Right: nearest-neighbour search always returns the three closest cards, however far. The danger: the model receives, say, the returns rule labelled as the answer, and states it confidently with a real-looking citation. The threshold turns that into "the policies don't cover this".

## Q. "What plugin, embedding dims, retrieval strategy?" (2026-11-29)

- Postgres extension: **pgvector** (0.8.7 on Neon, 0.8.2 on the laptop). Model: **bge-m3** on Workers AI (`@cf/baai/bge-m3`), **1,024 dimensions**, called through the Worker's `AI` binding (and the REST API from `npm run embed`).
- Retrieval: one passage per rule; the question embedded with the same model; inside the company's transaction, `WHERE org_id = $1 AND embedding_model = $2 ORDER BY embedding <=> $q LIMIT 3` (exact cosine nearest neighbours; RLS as the second guard); keep only similarity ≥ threshold (start 0.5, tuned on the question set), else abstain. No re-ranker. HNSW index plus `hnsw.iterative_scan` in prompt 8; search by words merged in (hybrid) only if the question set shows it helps with codes.

### Teach-back after prompt 3

**Q1. Why are the new products columns nullable?** Muhammad: "it can be null." That restates it; the why: the 18 existing products in each database have no description yet, so `NOT NULL` would make the migration itself fail (or force fake text), and these databases also serve the live step 07 Worker, which knows nothing about descriptions. Additive and nullable is what keeps step 07 safe.

**Q2. What stops a 768-number vector?** Muhammad: "if the dims differ it will be rejected." Right: the column type `vector(1024)` refuses it. Why it matters: a 768-number vector comes from a different model, and comparing it with bge-m3 vectors would give meaningless distances; the database refuses it at write time instead of a search silently going wrong later. (`embed()` will also check 1,024 before anything reaches the database, with a clearer message.)

## Q. Muhammad's questions after prompt 4 (2026-11-29)

- **Splitter sample input/output, and a rule that runs 4 or 40 lines?** Found a real gap: the splitter took only the numbered line, so a rule wrapped over several lines lost its continuation. Fixed: a rule now runs from its numbered line until a blank line, a heading or the next number, cited by the line it starts on; over 1,000 characters is refused. New test.
- **Why three embedders?** One job (text to 1,024 numbers), three places: inside the live Worker (the AI binding), on the laptop (REST API + token), in tests (word list, free, offline). Same shape, so the rest of the code doesn't care which.
- **When does the loader run? New or retired documents?** By hand: when a company is onboarded, when a policy file changes, or when the model changes. Changed file: replaced (same id). New file: added. Retired file: NOT removed yet (gap; to decide in prompt 6 with the admin tool). New documents day to day: the admin tool (prompt 6).
- **Where are dims stored?** In the column type `vector(1024)` on `policy_passages.embedding` and `products.description_embedding`; each row holds 1,024 numbers (`vector_dims(embedding)` = 1024), with `embedding_model` beside it.
- **How the test embedder works vs a real model:** topic checklist (27 topics, each a few word stems) vs a model trained on huge amounts of text that places everything on a continuous map; unrelated text still lands in the same space (parking 0.417, not 0). Different models = different maps.

### Teach-back after prompt 4

**Q1. Why embed before deleting?** Muhammad: "if we delete and then call, the customer gets nothing; else the old policy." Correct. The general pattern: do the step that can fail (an outside call) before the step that destroys, and wrap the destroy-and-replace in one transaction, so a failure leaves the old, still-correct version in place.

**Q2. What does parking = 0 (test) vs 0.417 (bge-m3) say about the threshold?** Muhammad: "not sure." Taught: a real model has no "unrelated" zero; every text gets some similarity, so the cut-off must be measured on that model's own scores, from questions we know the right answer to (prompt 7). A threshold chosen on the test embedder (0.3) would let parking (0.417) through on bge-m3 and cite a wrong rule. One threshold per model.

### Teach-back after prompt 5

**Q1. Threshold raised to 0.65: who gets wrongly told "not covered"?** Muhammad: "those whose score is now less." Right direction; concretely "how long do buyers have to pay?" (0.591) would abstain although Credit terms line 5 answers it. Hurt: the salesperson (and their customer) who has to chase a manager for something written down; the AI looks useless and people stop asking it. The trade-off: a high line means fewer wrong answers but more missed right ones (false abstentions); a low line means the opposite. Which costs more decides the line, and the question set measures both.

**Q2. Why not return the closest rule as "low confidence"?** Muhammad: "because it's a hard cut, there's nothing relevant below." Right that below the line we judged it not relevant; the deeper reason: a model given a passage tends to use it, and a real-looking citation ("Discounts, line 7") makes a wrong answer look checked. A "low confidence" label is easy to ignore; an empty result can't be misused.

## Prompt 6 choice (2026-11-29): retiring a policy document

Today a document can be added or replaced but never removed, so a retired policy stays searchable and keeps being cited.
- **A. A `remove_policy_document` admin tool (destructive) plus `npm run embed -- ... --prune`, which removes documents the loader put there whose file is gone (admin-added documents untouched)** (my pick)
- **B. Only the admin tool.**
- **C. Neither: an admin replaces the document with one saying it is withdrawn.**

### Teach-back after prompt 6

**Q1. Why is add_policy_document idempotent and create_order not?** Muhammad: "we want multiple orders, but policies have different requirements; not sure about ChatGPT." Close. Idempotent = doing it twice leaves the same state as doing it once. Sending the same document twice ends with that one document (the second call replaces the first). Placing the same order twice makes two orders. The hint tells a client whether retrying after a network failure is safe: a retried add_policy_document is harmless, a retried create_order can double an order (step 06's duplicate guard exists for that).

**Q2. Why only admins?** Muhammad: "a member adds a wrong policy and it's all a mess." Right. Sharper: the AI cites passages with authority to everyone in the company, so one bad passage ("discounts up to 50%") is repeated as official policy; a passage could also carry instructions aimed at the AI (prompt injection). Least privilege: the people who own policy own the writes.

## Q. "No database transaction open while embedding: how is that possible?" (2026-11-29)

The model call and the database are two separate trips. Step 1: the Worker sends the rules to Workers AI and gets the vectors back into a local variable (memory of this one request). Step 2: only then it opens a connection to Neon, BEGIN, delete + insert using those numbers, COMMIT, close. Analogy: fill in the bank form before you join the queue at the counter. Why: a transaction that has run its DELETE holds locks on those rows and a pooled connection; holding them for the second or two the model takes makes every other request touching that document, or needing a connection, wait, and if the model hangs the lock is held until a timeout.

## Prompt 7 (2026-11-30)

Choices: Muhammad said "your call": threshold 0.5 (inside the safe band 0.425 to 0.55, leaning strict for money rules); exact-SKU match in find_products rather than full hybrid search (the question set showed one miss, SPC-HLD-200 at 0.374).

### Teach-back after prompt 7

**Q1. Why write the questions in the salesperson's words?** (unanswered) Because that's what search by meaning exists for: an exam written in the policy's own words ("refund", "credit note") would pass even with search by words, so it can't tell whether meaning search works. Real users say "money back", "a month later", "broken".

**Q2. What does each mistake cost?** Muhammad: "not sure." An off-topic question that gets an answer: a confident wrong rule with a real citation, acted on (a refund or discount that wasn't allowed: real money, and trust once found out). A real question that gets "not covered": a salesperson asks a manager, minutes lost, and trust in the tool drops if it happens often. The first is usually more expensive per event, the second more frequent; which costs more decides where the line goes, which is why 0.5 leans strict.

## After the live test (2026-11-30): a bigger exam, and its honest result

Muhammad: "do all improvements; get our expectations, thinking and skill better." Added 8 off-topic questions (4 per company) after the live near miss (Indus parking 0.493). At 0.5 the exam now fails 2: "can I claim travel expenses?" (0.518, Returns line 8, return freight) and "do we price-match other supermarkets?" (0.509, Discounts line 9, saffron). Safe band now 0.525 to 0.55 (highest wrong 0.518, lowest right 0.565).

Choice:
- **A. Raise the threshold to 0.54** (middle of the new band). Passes 20/20 today, but only about 0.02 of margin each side.
- **B. Add a re-ranker:** keep vector search for the top 10, then score each (question, rule) pair with a cross-encoder (`@cf/baai/bge-reranker-base` on Workers AI) and put the threshold on that score. The common industry answer to "cite or abstain", because a cross-encoder reads question and rule together instead of comparing two separate maps. Costs a second model call per search; must be measured on the same exam before adopting.
- **My pick: A now, then B as a measured experiment;** adopt B only if the exam shows a clearly wider gap.
