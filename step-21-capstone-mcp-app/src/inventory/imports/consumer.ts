// Step 21: the import queue's consumer (SPEC.md 7.1). Cloudflare wakes the
// Worker's queue() handler with up to 5 messages; each message is one batch
// of up to 100 rows, written in ONE forTenant transaction.
//
// A message is data from the past, never trusted:
//   - authority at run time (AGENTS.md): before each batch, the person who
//     started the import must STILL be an admin of that company (read fresh
//     from D1). Removed or demoted since? The batch's rows are refused with
//     that reason and nothing is written;
//   - the plan at run time: a price list row that would create a product
//     past the plan's stocked-product limit is refused (checked with the
//     billing row locked, as everywhere);
//   - at least once: a batch delivered twice writes once. Rows already in
//     import_rows are skipped, movements carry a source_ref the database
//     keeps unique, and outcomes are inserted ON CONFLICT DO NOTHING.
import { forTenant, type TenantTx } from "../../platform/db";
import { lockPlan, withinLimit } from "../../platform/billing/limits";
import { atLeast, currentTenant, logEvent, tenantRoute } from "../../platform/tenant";
import { countStocked } from "../limits";
import { recordCount, recordMovement } from "../stock/queries";
import { saleSourceRef } from "./rules";
import type { ImportItem, ImportMessage } from "./start";

type Outcome = { rows: number[]; outcome: "imported" | "already_imported" | "failed" | "refused"; reason: string | null };

async function recordOutcomes(tx: TenantTx, importId: number, outcomes: Outcome[]): Promise<void> {
  const rows = outcomes.flatMap((o) => o.rows.map((r) => ({ r, o })));
  if (!rows.length) return;
  await tx.query(
    `INSERT INTO import_rows (org_id, import_id, row_number, outcome, reason)
     SELECT $1, $2, r, o, reason FROM unnest($3::int[], $4::text[], $5::text[]) AS b(r, o, reason)
     ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
    [tx.orgId, importId, rows.map((x) => x.r), rows.map((x) => x.o.outcome), rows.map((x) => x.o.reason?.slice(0, 300) ?? null)],
  );
}

// Marks the run finished when every row has an outcome.
async function finishIfDone(tx: TenantTx, importId: number): Promise<void> {
  await tx.query(
    `UPDATE imports i SET finished_at = now()
      WHERE i.org_id = $1 AND i.import_id = $2 AND i.finished_at IS NULL
        AND (SELECT count(*) FROM import_rows r WHERE r.org_id = i.org_id AND r.import_id = i.import_id) >= i.row_count`,
    [tx.orgId, importId],
  );
}

async function productBySku(tx: TenantTx, sku: string): Promise<{ productId: number; stocked: boolean } | null> {
  const [row] = await tx.query<{ product_id: number; stocked: boolean }>("SELECT product_id, stocked FROM products WHERE org_id = $1 AND lower(sku) = lower($2)", [tx.orgId, sku]);
  return row ? { productId: row.product_id, stocked: row.stocked } : null;
}

async function applyItem(tx: TenantTx, msg: ImportMessage, item: ImportItem, userId: string, plan: Awaited<ReturnType<typeof lockPlan>> | null): Promise<Outcome> {
  const done = (outcome: Outcome["outcome"], reason: string | null = null): Outcome => ({ rows: item.rows, outcome, reason });
  if (item.kind === "sales") {
    const p = await productBySku(tx, item.sku);
    if (!p) return done("failed", `No product with SKU ${item.sku}.`);
    // A till sale may take the shelf below zero (it flags a count).
    const r = await recordMovement(tx, { productId: p.productId, kind: "sold", qty: -item.qty, sourceType: "sales_import", sourceRef: saleSourceRef(item.reference), userId });
    return r.recorded ? done("imported") : done("already_imported", `Reference ${item.reference} for ${item.sku} was imported before.`);
  }
  if (item.kind === "count") {
    const p = await productBySku(tx, item.sku);
    if (!p) return done("failed", `No product with SKU ${item.sku}.`);
    await recordCount(tx, { productId: p.productId, counted: item.counted, sourceType: "count_import", sourceRef: `import-${msg.importId}`, userId });
    return done("imported");
  }
  // price_list: the supplier must exist; a new SKU becomes a stocked product
  // (within the plan); the supplier's line is set to this cost and pack.
  const [supplier] = await tx.query<{ supplier_id: number }>("SELECT supplier_id FROM suppliers WHERE org_id = $1 AND lower(name) = lower($2)", [tx.orgId, item.supplier]);
  if (!supplier) return done("failed", `No supplier named ${JSON.stringify(item.supplier)}. An admin adds it with save_supplier first.`);
  let p = await productBySku(tx, item.sku);
  if (!p) {
    const fits = withinLimit(plan!, "stocked_products", await countStocked(tx), 1, tx.orgId);
    if (!fits.ok) return done("refused", fits.reason);
    const [created] = await tx.query<{ product_id: number }>("INSERT INTO products (org_id, sku, name) VALUES ($1, $2, $3) RETURNING product_id", [tx.orgId, item.sku, item.name]);
    p = { productId: created!.product_id, stocked: true };
  }
  await tx.query(
    `INSERT INTO supplier_items AS si (org_id, supplier_id, product_id, supplier_sku, unit_cost, pack_size)
     VALUES ($1, $2, $3, nullif($4, ''), $5, $6)
     ON CONFLICT (org_id, supplier_id, product_id) DO UPDATE SET supplier_sku = coalesce(nullif($4, ''), si.supplier_sku), unit_cost = $5, pack_size = $6, updated_at = now()`,
    [tx.orgId, supplier.supplier_id, p.productId, item.supplierSku, item.unitCost, item.packSize],
  );
  return done("imported");
}

export async function consumeImportBatch(msg: ImportMessage): Promise<void> {
  const { orgId, userId, requestId } = msg.tenant;
  const who = await currentTenant(orgId, userId, requestId);
  if (!who.ok || !atLeast(who.ctx.role, "admin")) {
    // Authority at run time: the importer can't act any more. Record why,
    // write nothing else, and stop the run. The registry still says where
    // the company lives, so the refusal can be recorded without the person.
    const route = await tenantRoute(orgId);
    if (!route) return;
    const reason = !who.ok ? "The person who started this import is no longer a member of the company." : "The person who started this import is no longer an admin.";
    await forTenant(route, "write", async (tx) => {
      await recordOutcomes(tx, msg.importId, msg.items.map((i) => ({ rows: i.rows, outcome: "refused", reason })));
      await tx.query("UPDATE imports SET stopped_reason = coalesce(stopped_reason, $3) WHERE org_id = $1 AND import_id = $2", [tx.orgId, msg.importId, reason]);
      await finishIfDone(tx, msg.importId);
    });
    logEvent({ orgId, userId, requestId }, "import_batch_refused", { importId: msg.importId, batch: msg.batch, reason: !who.ok ? "not_a_member" : "not_admin" });
    return;
  }
  await forTenant(who.ctx, "write", async (tx) => {
    // A run that was stopped (cancelled through tasks/cancel, or a batch gave
    // up) writes nothing more: the rest of its rows are refused with why.
    const [run] = await tx.query<{ stopped_reason: string | null }>("SELECT stopped_reason FROM imports WHERE org_id = $1 AND import_id = $2", [tx.orgId, msg.importId]);
    if (run?.stopped_reason) {
      await recordOutcomes(tx, msg.importId, msg.items.map((i) => ({ rows: i.rows, outcome: "refused", reason: run.stopped_reason })));
      await finishIfDone(tx, msg.importId);
      return;
    }
    const seen = new Set(
      (await tx.query<{ row_number: number }>("SELECT row_number FROM import_rows WHERE org_id = $1 AND import_id = $2 AND row_number = ANY($3::int[])", [tx.orgId, msg.importId, msg.items.flatMap((i) => i.rows)])).map(
        (r) => r.row_number,
      ),
    );
    const todo = msg.items.filter((i) => !i.rows.every((r) => seen.has(r)));
    // The plan, read fresh before every batch with the billing row locked
    // (SPEC.md 7.1), so this batch is decided on the plan as it is NOW.
    // What an import can break mid-run is the stocked-product limit (a
    // price list creating products), checked per row in applyItem; the
    // imports-a-month slot was taken when the import started, so a company
    // that drops to Free still finishes the import it already started.
    const plan = await lockPlan(tx);
    const outcomes: Outcome[] = [];
    for (const item of todo) outcomes.push(await applyItem(tx, msg, item, userId, plan));
    await recordOutcomes(tx, msg.importId, outcomes);
    await finishIfDone(tx, msg.importId);
  });
  logEvent(who.ctx, "import_batch_done", { importId: msg.importId, batch: msg.batch, items: msg.items.length });
}

// The dead-letter queue: a batch that failed 5 times. Its rows are marked
// failed (not retried forever), so check_import always reaches an end and
// says what to do.
export async function consumeDeadLetter(msg: ImportMessage): Promise<void> {
  const route = await tenantRoute(msg.tenant.orgId);
  if (!route) return;
  const reason = "This row's batch failed 5 times (the database was unavailable). Import the file again: rows already imported are skipped.";
  await forTenant(route, "write", async (tx) => {
    await recordOutcomes(tx, msg.importId, msg.items.map((i) => ({ rows: i.rows, outcome: "failed", reason })));
    await tx.query("UPDATE imports SET stopped_reason = coalesce(stopped_reason, $3) WHERE org_id = $1 AND import_id = $2", [tx.orgId, msg.importId, "A batch kept failing and was given up; some rows were not imported."]);
    await finishIfDone(tx, msg.importId);
  });
  logEvent(msg.tenant, "import_batch_dead", { importId: msg.importId, batch: msg.batch });
}

// The Worker's queue() handler, by queue: the DLQ's names end in -dlq.
// Each message is acked when done; a failure retries just that message
// (Cloudflare moves it to the DLQ after max_retries).
export async function consumeImports(batch: MessageBatch<ImportMessage>): Promise<void> {
  const deadLetters = batch.queue.endsWith("-dlq");
  for (const message of batch.messages) {
    try {
      if (deadLetters) await consumeDeadLetter(message.body);
      else await consumeImportBatch(message.body);
      message.ack();
    } catch (error) {
      console.error(JSON.stringify({ event: "import_batch_retry", queue: batch.queue, attempts: message.attempts, kind: error instanceof Error ? error.name : "unknown" }));
      message.retry({ delaySeconds: Math.min(300, 30 * message.attempts) });
    }
  }
}
