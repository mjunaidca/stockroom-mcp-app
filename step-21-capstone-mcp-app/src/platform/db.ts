// The one door to the sales databases (Neon Postgres, through Hyperdrive).
// Every tool reaches Postgres through forTenant, and forTenant is the ONLY
// place in the Worker that (1) picks WHICH database a company lives in (the
// tenant router) and (2) sets which company a query is for.
//
// Step 07: two tiers (TENANCY.md). A shared-tier company lives in the shared
// database (env.HYPERDRIVE) with every other small company, kept apart by
// row-level security. A dedicated-tier company has its own Neon project,
// reached through its own Hyperdrive binding (env.HYPERDRIVE_<NAME>), named
// in the D1 tenant registry. Tools never know which one they got.
//
// Hyperdrive: env.HYPERDRIVE.connectionString looks like a normal Postgres
// address, but it points at Cloudflare's pool near this Worker, which keeps
// warm connections to Neon open for us. So "a new Client per call" is cheap
// now: it borrows a pooled connection instead of doing a fresh TCP and TLS
// handshake to Neon every time. Locally (npm run dev, npm test) the binding
// points straight at the local Postgres, with no pool.
//
// Hyperdrive pools in TRANSACTION mode: after each transaction the
// connection can go to another request, maybe for another company, and is
// RESET first. That is why the company is set with set_config(..., true),
// which lasts until the end of this transaction only (book lesson 19.9).
import { env } from "cloudflare:workers";
import { Client, type QueryResultRow } from "pg";
import type { TenantContext } from "./tenant";
import { span } from "./spans";

// Postgres cancels any statement that runs longer than this, so one slow
// query can't hold the Worker (or the database) for long.
const STATEMENT_TIMEOUT_MS = 5_000;
// Waiting for a connection: a free Neon branch that has gone to sleep takes
// a moment to wake (book lesson 19.17), so this is longer than one query.
const CONNECT_TIMEOUT_MS = 8_000;

// What a tool gets inside forTenant: a query function and the company it is
// for. The tool never chooses the company; it comes from the verified caller.
export interface TenantTx {
  orgId: string;
  query<T extends QueryResultRow>(sql: string, params?: unknown[]): Promise<T[]>;
}

export type Access = "read" | "write";

// What the router needs from the tenant context: the company and where it lives.
export type TenantRoute = Pick<TenantContext, "orgId" | "tier" | "hyperdriveBinding">;

// The router could not find the database a company is registered for.
// Fails closed: we never fall back to the shared database, or a dedicated
// company with a missing binding would write into everyone's tables.
export class TenantRoutingError extends Error {
  override name = "TenantRoutingError";
}

// Turns a tenant into the Hyperdrive connection string of its database.
export function connectionStringFor(tenant: TenantRoute): string {
  if (tenant.tier === "shared") return env.HYPERDRIVE.connectionString;
  const binding = tenant.hyperdriveBinding;
  // The registry only allows HYPERDRIVE_<NAME>, so a dedicated company can
  // never be pointed at the shared HYPERDRIVE binding; check again here.
  if (!binding || !/^HYPERDRIVE_[A-Z0-9_]+$/.test(binding)) {
    throw new TenantRoutingError("dedicated tenant without a valid Hyperdrive binding name");
  }
  // Env is typed from wrangler.jsonc; a binding chosen at run time needs an
  // index lookup, so we check the shape instead of trusting a cast.
  const candidate = (env as unknown as Record<string, unknown>)[binding];
  if (typeof candidate !== "object" || candidate === null || typeof (candidate as Hyperdrive).connectionString !== "string") {
    throw new TenantRoutingError(`no Hyperdrive binding ${binding} in this Worker`);
  }
  return (candidate as Hyperdrive).connectionString;
}

// Opens a connection, starts a transaction, names the company for this
// transaction only, runs `work`, commits, and always closes the connection.
//
// "read" transactions are READ ONLY: Postgres refuses any write inside them,
// whatever the SQL says. "write" is used only by create_order.
//
// If anything in `work` throws, the whole transaction rolls back, so a write
// tool never leaves half an order behind.
export async function forTenant<T>(tenant: TenantRoute, access: Access, work: (tx: TenantTx) => Promise<T>): Promise<T> {
  // Step 17: one span per transaction, so a trace shows how long each tool
  // waited on Neon (connect, the queries, commit). Which database, never SQL
  // or parameters.
  return span(
    "neon transaction",
    { "db.system.name": "postgresql", "db.operation.name": access === "read" ? "read-only transaction" : "transaction", "stockroom.tier": tenant.tier ?? "shared" },
    () => runTransaction(tenant, access, work),
  );
}

// Step 20: the one exception to "every transaction names a company". A
// Stripe webhook arrives knowing only a Checkout session ID or a Stripe
// customer ID. This opens a READ ONLY transaction in the SHARED database
// (where billing lives) that names that key instead of a company; the
// policies in 0017_billing.sql let it read exactly the one billing row that
// key names, and nothing else (no company is set, so every other table is
// empty to it). Used only by src/platform/billing/billing.ts, after Stripe's signature check.
export type StripeKey = { kind: "session"; id: string } | { kind: "customer"; id: string };

export async function forStripeLookup<T>(key: StripeKey, work: (tx: Pick<TenantTx, "query">) => Promise<T>): Promise<T> {
  if (!key.id) throw new Error("forStripeLookup needs a key");
  const setting = key.kind === "session" ? "app.stripe_session" : "app.stripe_customer";
  return span("neon transaction", { "db.system.name": "postgresql", "db.operation.name": "stripe lookup" }, () =>
    runTransaction({ orgId: "", tier: "shared", hyperdriveBinding: null }, "read", (tx) => work({ query: tx.query }), { setting, value: key.id }),
  );
}

async function runTransaction<T>(
  tenant: TenantRoute,
  access: Access,
  work: (tx: TenantTx) => Promise<T>,
  lookup?: { setting: "app.stripe_session" | "app.stripe_customer"; value: string },
): Promise<T> {
  const { orgId } = tenant;
  // An empty company would fail closed anyway (it matches no row), but a
  // caller without a company is a bug upstream, so say so loudly.
  if (!orgId && !lookup) throw new Error("forTenant needs a company");

  const client = new Client({
    // The tenant router. A dedicated database still gets set_config and
    // row-level security below: defence in depth, so a routing bug alone
    // can't show one company another's rows.
    connectionString: connectionStringFor(tenant),
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
  });
  // On Workers, closing the socket makes node-postgres report one last
  // "This socket has been closed" error after the work is done. A Client
  // with no error listener turns that into an unhandled rejection, so we
  // listen, ignore it while closing, and log anything else (without rows).
  let closing = false;
  client.on("error", (error) => {
    if (!closing) console.error("sales database connection error", describeDbError(error));
  });
  await client.connect();
  try {
    await client.query(access === "read" ? "BEGIN READ ONLY" : "BEGIN");
    // One round trip names the company AND sets the time limit, both for
    // this transaction only. $1 is a bound parameter, never pasted text.
    if (lookup) {
      // The setting name is one of two fixed strings (typed above), never input.
      await client.query(`SELECT set_config('${lookup.setting}', $1, true), set_config('statement_timeout', $2, true)`, [
        lookup.value,
        String(STATEMENT_TIMEOUT_MS),
      ]);
    } else {
      await client.query("SELECT set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true)", [
        orgId,
        String(STATEMENT_TIMEOUT_MS),
      ]);
    }
    const result = await work({
      orgId,
      query: async <R extends QueryResultRow>(sql: string, params: unknown[] = []) => (await client.query<R>(sql, params)).rows,
    });
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    closing = true;
    await client.end().catch(() => {});
  }
}

// What may go into a log line about a database error (book lesson 19.10,
// gap 6): the Postgres error code, the constraint or table name, and the
// error class. Never the message's `detail`, which can quote the row
// ("Key (org_id, email)=(...)"), never parameters, never the SQL text and
// never the connection string.
export function describeDbError(error: unknown): Record<string, string | undefined> {
  if (typeof error !== "object" || error === null) return { kind: typeof error };
  const e = error as { name?: string; code?: string; constraint?: string; table?: string; routine?: string };
  return { kind: e.name, code: e.code, constraint: e.constraint, table: e.table, routine: e.routine };
}
