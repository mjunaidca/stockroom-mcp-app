-- 0009: vector indexes for search by meaning (Step 08, field guide F4).
--
-- At today's size (a dozen passages and 18 products per company) Postgres
-- ignores these and does an EXACT search: it finds the company's rows by the
-- primary key (org_id comes first) and sorts them by distance. That is the
-- right plan for small data: exact, and fast enough.
--
-- An HNSW index ("hierarchical navigable small world": a graph you can walk
-- towards the nearest vectors without comparing against every row) starts
-- to matter at many thousands of rows per company. A local test with 20,000
-- passages: exact search 174 ms, HNSW 10 ms. It is APPROXIMATE (it can miss
-- a true neighbour) and it filters by company AFTER walking the graph, which
-- is why src/search.ts turns on hnsw.iterative_scan = strict_order for each
-- search: the walk keeps going until it has enough of THIS company's rows.
--
-- vector_cosine_ops: the index must be built for the same distance the
-- queries use (<=>, cosine). Defaults m = 16, ef_construction = 64.
--
-- Additive only (Step 07 shares these databases and never reads these columns).
CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw
  ON policy_passages USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS products_description_embedding_hnsw
  ON products USING hnsw (description_embedding vector_cosine_ops);
