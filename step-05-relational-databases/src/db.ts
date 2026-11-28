// The one door to the sales database (Neon Postgres). Every tool reads
// through readForCompany, so every query runs the same safe way.
//
// Why a new connection per call: a Worker may not keep a TCP connection open
// between requests (and must never keep data in memory between them, book
// lesson 17.4). Step 06 puts Hyperdrive in front, which pools connections for
// us; only the connection string changes then.
import { env } from "cloudflare:workers";
import { Client, type QueryResultRow } from "pg";

// A query that runs longer than this is cancelled by Postgres itself, so one
// slow question can't hold the Worker (or the database) for long.
const STATEMENT_TIMEOUT_MS = 5_000;

// What a tool gets: a query function and the company it may read. The tool
// never chooses the company; it comes from the verified caller.
export interface CompanyReader {
  orgId: string;
  query<T extends QueryResultRow>(sql: string, params?: unknown[]): Promise<T[]>;
}

// Opens a connection, starts a READ ONLY transaction, runs `work`, and always
// closes the connection. READ ONLY is a second lock on the door: even if a
// query here were wrong, Postgres refuses any INSERT, UPDATE or DELETE inside
// it. (Step 06 adds row-level security, set per transaction right here.)
export async function readForCompany<T>(orgId: string, work: (db: CompanyReader) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.DATABASE_URL });
  // On Workers, closing the socket makes node-postgres report one last
  // "This socket has been closed" error, after the work is done. A Client
  // with no error listener turns that into an unhandled rejection, so we
  // listen, ignore it while closing, and log anything else.
  let closing = false;
  client.on("error", (error) => {
    if (!closing) console.error("sales database connection error", error);
  });
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
    const result = await work({
      orgId,
      query: async <R extends QueryResultRow>(sql: string, params: unknown[] = []) =>
        (await client.query<R>(sql, params)).rows,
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
