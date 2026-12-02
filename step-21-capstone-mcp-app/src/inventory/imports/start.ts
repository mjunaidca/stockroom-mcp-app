// Step 21: starting a CSV import (SPEC.md 7.1). The same path for a file
// pasted into the chat (import_inventory_file, up to 200 rows) and one
// uploaded on the signed-in /imports page (up to 5,000).
//
//   1. check the whole file with the rules (./rules.ts): a bad header refuses
//      it; bad rows are reported, good rows go ahead;
//   2. in ONE transaction, with the company's billing row locked: check the
//      plan's imports-per-month, create the import, and record the rows that
//      already failed their checks;
//   3. after it commits, queue the good rows in batches of 100 (sales are
//      summed per (reference, sku) over the WHOLE file first, so a receipt
//      split across two batches is still one sale).
// Nothing touches stock here: the queue consumer does, one batch at a time.
import { env } from "cloudflare:workers";
import { forTenant } from "../../platform/db";
import { lockPlan, withinLimit } from "../../platform/billing/limits";
import { logEvent, toEnvelope, type TenantContext, type TenantEnvelope } from "../../platform/tenant";
import { countImportsThisMonth, QUEUE_FAILED } from "../limits";
import { checkFile, dropRepeatedTillLines, sumSales, type CountRow, type ImportKind, type PriceListRow, type SalesRow } from "./rules";

export const BATCH_ROWS = 100;
export const INLINE_MAX_ROWS = 200;

// One unit of work for the consumer. `rows` are the data row numbers it came
// from (1 = the first row under the header), for the per-row outcomes.
export type ImportItem =
  | { kind: "sales"; rows: number[]; reference: string; sku: string; qty: number }
  | { kind: "count"; rows: number[]; sku: string; counted: number }
  | { kind: "price_list"; rows: number[]; supplier: string; supplierSku: string; sku: string; name: string; unitCost: number; packSize: number };

export interface ImportMessage {
  tenant: TenantEnvelope;
  importId: number;
  kind: ImportKind;
  batch: number;
  items: ImportItem[];
}

export type StartResult =
  | { ok: true; importId: number; rows: number; queued: number; refusedNow: number; repeated: number; batches: number; ignoredColumns: string[]; firstProblems: string[] }
  | { ok: false; reason: string };

export async function startImport(tenant: TenantContext, kind: ImportKind, csv: string, maxRows: number): Promise<StartResult> {
  const file = checkFile(kind, csv, maxRows);
  if (!file.ok) return { ok: false, reason: file.reason! };
  const rowNumber = (line: number) => line - 1;

  let items: ImportItem[];
  // Rows that repeat an earlier till line of this file (review round 3):
  // recorded as already imported, with the line they repeat.
  let repeats: { line: number; of: number }[] = [];
  if (kind === "sales") {
    const deduped = dropRepeatedTillLines(file.good as { line: number; row: SalesRow }[]);
    repeats = deduped.repeats;
    items = sumSales(deduped.kept).map((s) => ({ kind: "sales", rows: s.lines.map(rowNumber), reference: s.reference, sku: s.sku, qty: s.qty }));
  } else if (kind === "count") {
    // One count per SKU per file: the LAST row for a SKU wins (a corrected
    // count further down the sheet), and every row for it shares the outcome.
    // Codex review: two rows for one SKU used to record only the first.
    const bySku = new Map<string, Extract<ImportItem, { kind: "count" }>>();
    for (const g of file.good as { line: number; row: CountRow }[]) {
      const key = g.row.sku.toLowerCase();
      const seen = bySku.get(key);
      bySku.set(key, { kind: "count", rows: [...(seen?.rows ?? []), rowNumber(g.line)], sku: g.row.sku, counted: g.row.counted_qty });
    }
    items = [...bySku.values()];
  } else {
    items = (file.good as { line: number; row: PriceListRow }[]).map((g) => ({
      kind: "price_list",
      rows: [rowNumber(g.line)],
      supplier: g.row.supplier,
      supplierSku: g.row.supplier_sku,
      sku: g.row.sku,
      name: g.row.name,
      unitCost: g.row.unit_cost,
      packSize: g.row.pack_size,
    }));
  }
  const total = file.good.length + file.bad.length;
  const batches: ImportItem[][] = [];
  for (let i = 0; i < items.length; i += BATCH_ROWS) batches.push(items.slice(i, i + BATCH_ROWS));

  const started = await forTenant(tenant, "write", async (tx) => {
    const fits = withinLimit(await lockPlan(tx), "imports_per_month", await countImportsThisMonth(tx), 1, tx.orgId);
    if (!fits.ok) return { refused: fits.reason };
    const [row] = await tx.query<{ import_id: number }>(
      `INSERT INTO imports (org_id, kind, started_by, row_count, batch_count, finished_at)
       VALUES ($1, $2, $3, $4, $5, CASE WHEN $5 = 0 THEN now() END) RETURNING import_id`,
      [tx.orgId, kind, tenant.userId, total, batches.length],
    );
    if (file.bad.length) {
      await tx.query(
        `INSERT INTO import_rows (org_id, import_id, row_number, outcome, reason)
         SELECT $1, $2, r, 'failed', reason FROM unnest($3::int[], $4::text[]) AS b(r, reason)`,
        [tx.orgId, row!.import_id, file.bad.map((b) => rowNumber(b.line)), file.bad.map((b) => b.reason.slice(0, 300))],
      );
    }
    if (repeats.length) {
      await tx.query(
        `INSERT INTO import_rows (org_id, import_id, row_number, outcome, reason)
         SELECT $1, $2, r, 'already_imported', reason FROM unnest($3::int[], $4::text[]) AS b(r, reason)`,
        [tx.orgId, row!.import_id, repeats.map((r) => rowNumber(r.line)), repeats.map((r) => `Line ${r.line} repeats line ${r.of} (the same till line exported twice), so it was counted once.`)],
      );
    }
    return { importId: row!.import_id };
  });
  if ("refused" in started) return { ok: false, reason: started.refused! };

  // Queued only after the import row is committed, so the consumer always
  // finds it. If the queue refuses (an outage), the import is STOPPED at once
  // with the reason, instead of looking "in progress" until it counts as
  // stalled (Codex grade review): batches already queued then refuse their
  // rows, and the person runs the same file again (rows already imported are
  // skipped). The stopped run doesn't count against the month's imports.
  const envelope = toEnvelope(tenant);
  try {
    for (let i = 0; i < batches.length; i += 100) {
      await env.IMPORTS.sendBatch(
        batches.slice(i, i + 100).map((items, j) => ({ body: { tenant: envelope, importId: started.importId, kind, batch: i + j, items } satisfies ImportMessage })),
      );
    }
  } catch (error) {
    logEvent(tenant, "import_queue_failed", { importId: started.importId, kind: error instanceof Error ? error.name : "unknown" });
    await forTenant(tenant, "write", (tx) =>
      tx.query("UPDATE imports SET stopped_reason = coalesce(stopped_reason, $3) WHERE org_id = $1 AND import_id = $2", [tx.orgId, started.importId, QUEUE_FAILED]),
    );
    return { ok: false, reason: `Import ${started.importId} could not be started: the background queue is unavailable just now. Nothing was imported and it doesn't count against this month's imports. Run the same file again in a few minutes.` };
  }
  logEvent(tenant, "import_started", { importId: started.importId, kind, rows: total, batches: batches.length, refusedNow: file.bad.length });
  return {
    ok: true,
    importId: started.importId,
    rows: total,
    queued: items.length,
    refusedNow: file.bad.length,
    repeated: repeats.length,
    batches: batches.length,
    ignoredColumns: file.ignoredColumns,
    firstProblems: file.bad.slice(0, 5).map((b) => b.reason),
  };
}
