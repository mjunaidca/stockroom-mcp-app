// The one door to the sales database (Neon Postgres, through Hyperdrive).
// Every tool reaches Postgres through forTenant, and forTenant is the ONLY
// place in the Worker that sets which company a query is for.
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

// Opens a connection, starts a transaction, names the company for this
// transaction only, runs `work`, commits, and always closes the connection.
//
// "read" transactions are READ ONLY: Postgres refuses any write inside them,
// whatever the SQL says. "write" is used only by create_order.
//
// If anything in `work` throws, the whole transaction rolls back, so a write
// tool never leaves half an order behind.
export async function forTenant<T>(orgId: string, access: Access, work: (tx: TenantTx) => Promise<T>): Promise<T> {
  // An empty company would fail closed anyway (it matches no row), but a
  // caller without a company is a bug upstream, so say so loudly.
  if (!orgId) throw new Error("forTenant needs a company");

  const client = new Client({
    connectionString: env.HYPERDRIVE.connectionString,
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
    await client.query("SELECT set_config('app.tenant_id', $1, true), set_config('statement_timeout', $2, true)", [
      orgId,
      String(STATEMENT_TIMEOUT_MS),
    ]);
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
