-- The tenant registry (Step 07): which isolation tier each company is on,
-- and for a dedicated company, which Hyperdrive binding reaches its own
-- database. It lives here in D1, beside the companies, because the server
-- must know the tier BEFORE it knows which Postgres to open.
--
-- Not a Better Auth table: written by hand, never by `npm run auth:generate`.
CREATE TABLE "tenant" (
  "org_id" TEXT PRIMARY KEY NOT NULL REFERENCES "organization" ("id") ON DELETE CASCADE,
  "tier" TEXT NOT NULL DEFAULT 'shared' CHECK ("tier" IN ('shared', 'dedicated')),
  -- The name of a Hyperdrive binding in wrangler.jsonc, such as
  -- HYPERDRIVE_ACME. Never a connection string: those stay in Cloudflare.
  "hyperdrive_binding" TEXT,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  -- A shared company has no binding of its own; a dedicated one must have one.
  -- The IS NOT NULL matters: GLOB on NULL gives NULL, and a CHECK that gives
  -- NULL passes, so without it a dedicated row with no binding would slip in.
  CHECK (("tier" = 'shared' AND "hyperdrive_binding" IS NULL)
      OR ("tier" = 'dedicated' AND "hyperdrive_binding" IS NOT NULL
          AND "hyperdrive_binding" GLOB 'HYPERDRIVE_[A-Z0-9_]*'))
);

-- Every company that already exists starts on the shared tier.
INSERT INTO "tenant" ("org_id", "tier") SELECT "id", 'shared' FROM "organization";
