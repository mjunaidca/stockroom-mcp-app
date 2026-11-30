-- 0008: search by meaning (Step 08, book lessons 19.13 to 19.16).
--
-- pgvector adds a column type, vector(n), and a cosine-distance operator,
-- <=>, so passages of a company's documents can be found by what they mean.
-- Everything stays in this database, under the same forced row-level
-- security as the sales rows: no second store with its own copy of every
-- company's text.
--
-- ADDITIVE ONLY. Step 08 shares its two databases with Step 07, which is
-- still live and graded, so this file only adds: an extension, two tables
-- and three nullable columns. Nothing is renamed, dropped or tightened, and
-- Step 07's code never names any of it.

-- Once per database (it is not per server). On Neon the owner role may
-- create it; locally you are a superuser.
CREATE EXTENSION IF NOT EXISTS vector;

-- One row per document a company has loaded (discounts, returns, ...).
-- document_id is a short slug (discounts), unique per company, so two
-- companies can each have their own "discounts".
CREATE TABLE policy_documents (
  org_id         text NOT NULL,
  document_id    text NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9-]{0,39}$'),
  title          text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120),
  -- Where a person finds it, cited with every passage (policies/discounts.md).
  file           text NOT NULL CHECK (length(file) BETWEEN 1 AND 200),
  -- Fingerprint of the whole text: tells a reload whether anything changed.
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  -- A Better Auth user id, or 'loader' for npm run embed.
  updated_by     text NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- One row per rule: the unit a search returns and an answer cites.
-- The company sits on the SAME row as the vector (book 19.13): a search
-- filters and ranks in one place, instead of joining a separate embeddings
-- table and losing results to other companies' vectors.
CREATE TABLE policy_passages (
  org_id          text    NOT NULL,
  document_id     text    NOT NULL,
  -- The line in the document file where the rule starts: the citation.
  line            integer NOT NULL CHECK (line BETWEEN 1 AND 10000),
  content         text    NOT NULL CHECK (length(trim(content)) BETWEEN 1 AND 2000),
  -- vector(1024): bge-m3's size. A vector of any other length is refused
  -- by the column type itself.
  embedding       vector(1024) NOT NULL,
  -- Which model made the vector. Search reads only the current model's rows,
  -- because positions from two models can't be compared.
  embedding_model text    NOT NULL CHECK (length(embedding_model) BETWEEN 1 AND 80),
  PRIMARY KEY (org_id, document_id, line),
  -- The company is part of the foreign key, so a passage can never point at
  -- another company's document. Replacing a document deletes it, and its
  -- passages go with it.
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- Products by meaning ("something to wash greasy pans"). The Step 05 schema
-- has no description, so one is added here, with its vector. All nullable:
-- Step 07 never writes them, and a product without a description simply
-- can't be found by meaning.
ALTER TABLE products
  ADD COLUMN description text CHECK (length(trim(description)) BETWEEN 1 AND 500),
  ADD COLUMN description_embedding vector(1024),
  ADD COLUMN description_embedding_model text,
  -- A vector always says which model made it, and only a described product has one.
  ADD CONSTRAINT products_embedding_has_model
    CHECK ((description_embedding IS NULL) = (description_embedding_model IS NULL)),
  ADD CONSTRAINT products_embedding_needs_description
    CHECK (description_embedding IS NULL OR description IS NOT NULL);

-- Forced row-level security, exactly like 0006: one policy for every role,
-- the company from app.tenant_id, USING for reads and WITH CHECK for writes.
-- (products already has it.)
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['public.policy_documents', 'public.policy_passages'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      $p$CREATE POLICY one_company ON %s FOR ALL
           USING (org_id = current_setting('app.tenant_id', true))
           WITH CHECK (org_id = current_setting('app.tenant_id', true))$p$,
      t);
  END LOOP;
END
$$;

-- The connector: search reads both tables; add_policy_document replaces a
-- document by deleting its row (the passages follow by cascade) and
-- inserting the new one. No UPDATE, no DELETE on passages, no TRUNCATE.
-- products needs nothing new: its SELECT grant covers the new columns.
GRANT SELECT, INSERT, DELETE ON policy_documents TO stockroom_app;
GRANT SELECT, INSERT ON policy_passages TO stockroom_app;
REVOKE TRUNCATE ON policy_documents, policy_passages FROM CURRENT_USER;
