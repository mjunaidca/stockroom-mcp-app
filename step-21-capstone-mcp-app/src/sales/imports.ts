// Step 12: background order imports, the producer side.
//
// bulk_import_orders does only the quick part (DISCUSSION.md, "accept, then
// report"): read the file, check it, group its rows into whole orders, record
// the import in Neon, put envelopes of whole orders on the queue, and answer
// with an import ID. The Worker's queue() consumer writes the orders later.
//
// Muhammad's picks (DISCUSSION.md, prompt 2):
// - one row per order LINE, grouped by the client's order_ref; an order is
//   never split across two envelopes (so it is saved whole or not at all);
// - the client's order_ref is the duplicate guard (orders.source_ref);
// - the price in the file is kept (a past sale keeps its agreed price);
// - unknown customers or SKUs fail that order; nothing is created;
// - admins only; at most 1,000 rows and 100 KB per call.
import type { TenantTx } from "../platform/db";
import type { TenantEnvelope } from "../platform/tenant";
import { span } from "../platform/spans";

export const IMPORT_MAX_ROWS = 1000;
export const IMPORT_MAX_BYTES = 100_000;
// Rows per envelope. A queue message may be 128 KB; 50 rows is about 5 KB,
// and keeps each consumer transaction short.
export const ROWS_PER_ENVELOPE = 50;
// One order can't be bigger than one envelope (it is never split).
export const MAX_LINES_PER_ORDER = ROWS_PER_ENVELOPE;

// The columns the file must have, in any order. Other columns are ignored, so
// an export with extra fields (notes, salesperson) works without editing.
export const IMPORT_COLUMNS = ["order_ref", "order_date", "customer_email", "sku", "quantity", "unit_price"] as const;
type Column = (typeof IMPORT_COLUMNS)[number];

// One order from the file, as it travels in an envelope.
export interface ImportOrder {
  ref: string;
  date: string;
  customerEmail: string;
  // The file's row numbers (the header is row 1), for the admin to find them.
  rows: number[];
  lines: { sku: string; quantity: number; unitPrice: number }[];
}

// An order the file itself already rules out (a bad date, a quantity of
// zero, rows that disagree). It never goes on the queue; its outcome is
// recorded as failed when the import starts.
export interface RejectedOrder {
  ref: string;
  rows: number[];
  reason: string;
}

// The queue message. `tenant` is the step 07 envelope: the consumer reads
// the company and the person from HERE (never from the order data) and
// re-checks both against D1 before it writes anything.
export interface ImportMessage {
  tenant: TenantEnvelope;
  importId: number;
  envelope: number;
  orders: ImportOrder[];
}

export type ParsedImport =
  | { ok: true; rowCount: number; orders: ImportOrder[]; rejected: RejectedOrder[] }
  | { ok: false; message: string };

// --- Reading the file -------------------------------------------------------

// A small CSV reader (RFC 4180): commas, double quotes around a field that
// has a comma or a line break, "" for a quote inside quotes, \n or \r\n line
// ends. Each record keeps the file row it started on.
function readCsv(text: string): { row: number; fields: string[] }[] | { error: string } {
  const records: { row: number; fields: string[] }[] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let row = 1;
  let startRow = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else {
        if (c === "\n") row++;
        field += c;
      }
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") {
      fields.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      fields.push(field);
      records.push({ row: startRow, fields });
      fields = [];
      field = "";
      row++;
      startRow = row;
    } else field += c;
  }
  if (quoted) return { error: `Row ${startRow} opens a quote (") that never closes.` };
  if (field !== "" || fields.length) {
    fields.push(field);
    records.push({ row: startRow, fields });
  }
  // Blank lines (an empty export ending, a gap) are not rows.
  return records.filter((r) => r.fields.some((f) => f.trim() !== ""));
}

const REF = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,63}$/;
const SKU = /^[A-Z0-9][A-Z0-9-]{1,39}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PRICE = /^\d{1,10}(\.\d{1,2})?$/;

function isRealDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(value);
}

// Checks the whole file and groups its rows into orders. A problem with the
// FILE (size, header, a broken quote) refuses the call: nothing is imported.
// A problem with one ROW fails only the order it belongs to.
export function parseImport(csv: string, today: string): ParsedImport {
  const bytes = new TextEncoder().encode(csv).length;
  if (bytes > IMPORT_MAX_BYTES) {
    return { ok: false, message: `The file is ${Math.ceil(bytes / 1000)} KB; one import takes at most ${IMPORT_MAX_BYTES / 1000} KB. Split it into several imports (whole orders in each); orders already imported are skipped.` };
  }
  const records = readCsv(csv.replace(/^﻿/, ""));
  if ("error" in records) return { ok: false, message: `${records.error} Nothing was imported.` };
  const [header, ...rows] = records;
  if (!header) return { ok: false, message: "The file is empty. Nothing was imported." };

  const names = header.fields.map((f) => f.trim().toLowerCase());
  const missing = IMPORT_COLUMNS.filter((c) => !names.includes(c));
  if (missing.length) {
    return {
      ok: false,
      message:
        `The first row must name the columns. Missing: ${missing.join(", ")}. ` +
        `Needed (any order, extra columns are ignored): ${IMPORT_COLUMNS.join(", ")}. One row per order line; rows with the same order_ref are one order. Nothing was imported.`,
    };
  }
  if (rows.length === 0) return { ok: false, message: "The file has a header but no rows. Nothing was imported." };
  if (rows.length > IMPORT_MAX_ROWS) {
    return { ok: false, message: `The file has ${rows.length} rows; one import takes at most ${IMPORT_MAX_ROWS}. Split it into several imports (whole orders in each); orders already imported are skipped.` };
  }
  const at = Object.fromEntries(IMPORT_COLUMNS.map((c) => [c, names.indexOf(c)])) as Record<Column, number>;

  // Group rows by order_ref, remembering each order's first problem.
  const groups = new Map<string, { rows: number[]; date: string; email: string; lines: ImportOrder["lines"]; problem?: string }>();
  for (const { row, fields } of rows) {
    const get = (c: Column) => (fields[at[c]] ?? "").trim();
    const ref = get("order_ref");
    // A row with no usable order_ref can't be grouped or reported by order;
    // it becomes its own failed "order" named after the row.
    const key = REF.test(ref) ? ref : `row-${row}`;
    let group = groups.get(key);
    if (!group) {
      group = { rows: [], date: get("order_date"), email: get("customer_email").toLowerCase(), lines: [] };
      groups.set(key, group);
    }
    group.rows.push(row);
    if (group.problem) continue;

    const sku = get("sku").toUpperCase();
    const quantityText = get("quantity");
    const priceText = get("unit_price");
    const quantity = Number(quantityText);
    if (!REF.test(ref)) group.problem = `Row ${row}: order_ref "${ref.slice(0, 40)}" must be 1 to 64 letters, digits, dots, dashes, underscores or slashes.`;
    else if (get("order_date") !== group.date || get("customer_email").toLowerCase() !== group.email)
      group.problem = `Row ${row}: rows of ${ref} disagree on order_date or customer_email; one order has one date and one customer.`;
    else if (!isRealDate(group.date)) group.problem = `Row ${row}: order_date "${group.date}" must be a real date, YYYY-MM-DD.`;
    else if (group.date > today) group.problem = `Row ${row}: order_date ${group.date} is in the future.`;
    else if (!EMAIL.test(group.email) || group.email.length > 254) group.problem = `Row ${row}: customer_email "${group.email.slice(0, 60)}" is not an email address.`;
    else if (!SKU.test(sku)) group.problem = `Row ${row}: sku "${sku.slice(0, 40)}" must be letters, digits and dashes, such as OIL-CAN-5.`;
    else if (!/^\d+$/.test(quantityText) || quantity < 1 || quantity > 100000) group.problem = `Row ${row}: quantity "${quantityText}" must be a whole number from 1 to 100000.`;
    else if (!PRICE.test(priceText)) group.problem = `Row ${row}: unit_price "${priceText}" must be a number with at most 2 decimals, such as 2450 or 2450.50.`;
    else if (group.lines.some((l) => l.sku === sku)) group.problem = `Row ${row}: ${sku} appears twice in ${ref}; put it on one row with the total quantity.`;
    else if (group.lines.length >= MAX_LINES_PER_ORDER) group.problem = `${ref} has more than ${MAX_LINES_PER_ORDER} lines; split it in the source system.`;
    else group.lines.push({ sku, quantity, unitPrice: Number(priceText) });
  }

  const orders: ImportOrder[] = [];
  const rejected: RejectedOrder[] = [];
  for (const [ref, g] of groups) {
    if (g.problem) rejected.push({ ref, rows: g.rows, reason: g.problem });
    else orders.push({ ref, date: g.date, customerEmail: g.email, rows: g.rows, lines: g.lines });
  }
  return { ok: true, rowCount: rows.length, orders, rejected };
}

// --- Packing envelopes ------------------------------------------------------

// Fills envelopes of up to ROWS_PER_ENVELOPE rows with WHOLE orders, in file
// order. An order that doesn't fit in the current envelope starts the next
// one, so no order is ever split between two consumer runs.
export function packEnvelopes(orders: ImportOrder[]): ImportOrder[][] {
  const envelopes: ImportOrder[][] = [];
  let current: ImportOrder[] = [];
  let rows = 0;
  for (const order of orders) {
    if (rows + order.lines.length > ROWS_PER_ENVELOPE && current.length) {
      envelopes.push(current);
      current = [];
      rows = 0;
    }
    current.push(order);
    rows += order.lines.length;
  }
  if (current.length) envelopes.push(current);
  return envelopes;
}

// --- Recording the import ---------------------------------------------------

// Saves the import and the outcomes of orders the file already ruled out,
// in one transaction (inside forTenant, so row-level security applies).
// Runs BEFORE anything goes on the queue: the consumer must always find the
// import it belongs to.
export async function recordImport(
  db: TenantTx,
  startedBy: string,
  parsed: { rowCount: number; orders: ImportOrder[]; rejected: RejectedOrder[] },
  envelopeCount: number,
): Promise<number> {
  const [created] = await db.query<{ import_id: number }>(
    `INSERT INTO imports (org_id, started_by, row_count, order_count, batch_count)
     VALUES ($1, $2, $3, $4, $5) RETURNING import_id`,
    [db.orgId, startedBy, parsed.rowCount, parsed.orders.length + parsed.rejected.length, envelopeCount],
  );
  const importId = created!.import_id;
  if (parsed.rejected.length) {
    await db.query(
      `INSERT INTO import_outcomes (org_id, import_id, order_ref, outcome, rows, reason)
       SELECT $1, $2, r.ref, 'failed', ARRAY(SELECT jsonb_array_elements_text(r.rows)::int), r.reason
         FROM jsonb_to_recordset($3::jsonb) AS r(ref text, rows jsonb, reason text)
       ON CONFLICT DO NOTHING`,
      [db.orgId, importId, JSON.stringify(parsed.rejected)],
    );
  }
  return importId;
}

// If the envelopes could not be put on the queue, the import is stopped
// with a reason instead of waiting forever for work that will never come.
export async function stopImport(db: TenantTx, importId: number, reason: string): Promise<void> {
  await db.query("UPDATE imports SET stopped_reason = $3 WHERE org_id = $1 AND import_id = $2 AND stopped_reason IS NULL", [db.orgId, importId, reason]);
}

// sendBatch takes at most 100 messages per call.
export async function sendEnvelopes(queue: Queue<ImportMessage>, messages: ImportMessage[]): Promise<void> {
  for (let i = 0; i < messages.length; i += 100) {
    const chunk = messages.slice(i, i + 100);
    // Step 17: a span per batch, so the trace shows the hand-off to the queue.
    await span("queue send", { "messaging.system": "cloudflare_queues", "messaging.destination.name": "stockroom-inventory-imports", "messaging.batch.message_count": chunk.length }, () =>
      queue.sendBatch(chunk.map((body) => ({ body }))),
    );
  }
}

// --- Reporting --------------------------------------------------------------

export interface ImportStatus {
  import_id: number;
  started_at: string;
  state: "in_progress" | "finished" | "stopped";
  stopped_reason: string | null;
  rows: number;
  orders: number;
  imported: number;
  already_imported: number;
  failed: number;
  refused: number;
  waiting: number;
  failure_kinds: { kind: string; orders: number }[];
  failed_examples: { order_ref: string; rows: number[]; reason: string }[];
}

export const FAILED_EXAMPLES = 10;

// Counted from the outcome slips every time, never from a stored counter, so
// an envelope delivered twice can't count twice. Only imports this person
// started, in this company (row-level security does the company part).
// importId omitted = their most recent import.
// How long an import may show nothing written before it counts as stalled.
export const STALLED_AFTER_MS = 15 * 60 * 1000;

export async function importStatus(db: TenantTx, userId: string, importId?: number): Promise<ImportStatus | null> {
  const [job] = await db.query<{ import_id: number; started_at: string; row_count: number; order_count: number; stopped_reason: string | null }>(
    `SELECT import_id, to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_at, row_count, order_count, stopped_reason
       FROM imports
      WHERE org_id = $1 AND started_by = $2 AND ($3::int IS NULL OR import_id = $3)
      ORDER BY import_id DESC LIMIT 1`,
    [db.orgId, userId, importId ?? null],
  );
  if (!job) return null;
  const counts = await db.query<{ outcome: string; n: number }>(
    "SELECT outcome, count(*)::int AS n FROM import_outcomes WHERE org_id = $1 AND import_id = $2 GROUP BY outcome",
    [db.orgId, job.import_id],
  );
  const n = (o: string) => counts.find((c) => c.outcome === o)?.n ?? 0;
  // Reasons name the email or SKU, so many failures have many different
  // texts; group them into a few kinds so a big import stays a small reply.
  const kinds = await db.query<{ kind: string; orders: number }>(
    `SELECT CASE WHEN reason LIKE 'No customer%' THEN 'unknown customer'
                 WHEN reason LIKE 'Not in your company''s catalog%' THEN 'unknown SKU'
                 WHEN reason LIKE 'Could not be written%' THEN 'gave up after retries'
                 WHEN reason LIKE 'Row %' OR reason LIKE '% has more than %' THEN 'invalid row in the file'
                 ELSE 'other' END AS kind,
            count(*)::int AS orders
       FROM import_outcomes WHERE org_id = $1 AND import_id = $2 AND outcome = 'failed'
      GROUP BY 1`,
    [db.orgId, job.import_id],
  );
  // Biggest kind first; ties by name, sorted here rather than in SQL because
  // Postgres sorts text by the database's locale ("unknown SKU" comes before
  // "unknown customer" on one server and after it on another).
  kinds.sort((a, b) => b.orders - a.orders || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
  const examples = await db.query<{ order_ref: string; rows: number[]; reason: string }>(
    `SELECT order_ref, rows, reason FROM import_outcomes
      WHERE org_id = $1 AND import_id = $2 AND outcome = 'failed'
      ORDER BY rows[1] LIMIT ${FAILED_EXAMPLES}`,
    [db.orgId, job.import_id],
  );
  const recorded = counts.reduce((sum, c) => sum + c.n, 0);
  const waiting = Math.max(0, job.order_count - recorded);
  // Review fix (step 20, since step 12): if the queue send failed AND
  // marking the import stopped failed too, the import used to say "in
  // progress" forever. The queue retries an envelope within minutes (5
  // tries, 30 s apart) and the dead-letter consumer records the ones that
  // give up, so an import with NOTHING recorded after STALLED_AFTER_MS never
  // reached the queue: say so, with what to do.
  const stalled =
    !job.stopped_reason && waiting > 0 && recorded === 0 && Date.now() - Date.parse(job.started_at) > STALLED_AFTER_MS
      ? "Stopped: no order of this import was written within 15 minutes, so it most likely never reached the queue. Nothing from it is saved; run the same file again (orders already saved are skipped)."
      : null;
  return {
    import_id: job.import_id,
    started_at: job.started_at,
    state: job.stopped_reason || stalled ? "stopped" : waiting === 0 ? "finished" : "in_progress",
    stopped_reason: job.stopped_reason ?? stalled,
    rows: job.row_count,
    orders: job.order_count,
    imported: n("imported"),
    already_imported: n("already_imported"),
    failed: n("failed"),
    refused: n("refused"),
    waiting,
    failure_kinds: kinds,
    failed_examples: examples,
  };
}
