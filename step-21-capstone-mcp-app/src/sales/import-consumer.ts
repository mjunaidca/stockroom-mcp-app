// Step 12: background order imports, the consumer side (the "cook").
//
// Cloudflare wakes the Worker's queue() handler with a batch of envelopes
// (wrangler.jsonc: up to 5 at a time). For EACH envelope:
//
//   1. Re-check authority NOW, in D1: is the person who started the import
//      still a member of this company, and still an admin? The tool checked
//      at the click; this runs minutes later with nobody in the room. If not
//      (or the import was already stopped), stop the import with a reason,
//      mark this envelope's orders "refused", write nothing.
//   2. Check the import belongs to this company (row-level security does the
//      looking: another company's import ID simply isn't there).
//   3. Save each order inside one transaction, each behind its own savepoint,
//      so one bad order can't undo the others. An order is saved WHOLE or not
//      at all. The duplicate guard is the database's: UNIQUE (org_id,
//      source_ref) with ON CONFLICT DO NOTHING.
//   4. Write exactly one outcome per order (its primary key makes a second
//      delivery of this envelope a no-op).
//   5. ack() the envelope once its transaction committed, so a crash later in
//      the batch replays only the envelopes not yet saved.
//
// Which errors retry (DISCUSSION.md):
// - a database or D1 hiccup: retry() the envelope, waiting longer each time;
//   after max_retries (5) Cloudflare moves it to the dead-letter queue;
// - a bad order (unknown customer or SKU): never retried, it is an outcome;
// - lost authority: never retried, the import is stopped.
import { forTenant, describeDbError, type TenantTx } from "../platform/db";
import type { ImportMessage, ImportOrder } from "./imports";
import { currentTenant, logEvent, tenantRoute, type TenantEnvelope } from "../platform/tenant";
import { companyUsage, overPlanReason } from "../platform/billing/usage";

export const RETRY_BASE_SECONDS = 30;

type Outcome = { ref: string; outcome: "imported" | "already_imported" | "failed" | "refused"; rows: number[]; orderNumber?: string; reason?: string };

// Writes outcomes once: a slip that already exists is left as it was.
async function recordOutcomes(db: TenantTx, importId: number, outcomes: Outcome[]): Promise<void> {
  if (!outcomes.length) return;
  await db.query(
    `INSERT INTO import_outcomes (org_id, import_id, order_ref, outcome, rows, order_number, reason)
     SELECT $1, $2, o.ref, o.outcome, ARRAY(SELECT jsonb_array_elements_text(o.rows)::int), o.order_number, o.reason
       FROM jsonb_to_recordset($3::jsonb) AS o(ref text, outcome text, rows jsonb, order_number text, reason text)
     ON CONFLICT (org_id, import_id, order_ref) DO NOTHING`,
    [db.orgId, importId, JSON.stringify(outcomes.map((o) => ({ ref: o.ref, outcome: o.outcome, rows: o.rows, order_number: o.orderNumber ?? null, reason: o.reason ?? null })))],
  );
}

// Saves one order, or says why not. Runs inside the envelope's transaction.
async function saveOrder(db: TenantTx, startedBy: string, order: ImportOrder): Promise<Outcome> {
  const base = { ref: order.ref, rows: order.rows };
  const [customer] = await db.query<{ customer_id: number }>("SELECT customer_id FROM customers WHERE org_id = $1 AND email = $2", [db.orgId, order.customerEmail]);
  // Same words whether the customer is unknown everywhere or belongs to
  // another company (book lesson 19.10): the reply never hints at other tenants.
  if (!customer) return { ...base, outcome: "failed", reason: `No customer with the email ${order.customerEmail} in your company. Add the customer first, or fix the email, then import the file again.` };

  const skus = order.lines.map((l) => l.sku);
  const products = await db.query<{ product_id: number; sku: string }>("SELECT product_id, sku FROM products WHERE org_id = $1 AND sku = ANY($2::text[])", [db.orgId, skus]);
  const bySku = new Map(products.map((p) => [p.sku, p.product_id]));
  const missing = skus.filter((s) => !bySku.has(s));
  if (missing.length) return { ...base, outcome: "failed", reason: `Not in your company's catalog: ${missing.join(", ")}. Fix the SKU or add the product, then import the file again.` };

  // The same lock create_order takes, so order numbers stay unique when an
  // import and a chat order land at the same moment.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('create_order:' || $1, 0))", [db.orgId]);
  const [inserted] = await db.query<{ order_id: number; order_number: string }>(
    `INSERT INTO orders (org_id, order_number, customer_id, order_date, created_by, source_ref)
     SELECT $1, 'SO-' || (coalesce(max(substring(order_number FROM 4)::bigint), 1000) + 1), $2, $3::date, $4, $5
       FROM orders WHERE org_id = $1
     ON CONFLICT (org_id, source_ref) DO NOTHING
     RETURNING order_id, order_number`,
    [db.orgId, customer.customer_id, order.date, startedBy, order.ref],
  );
  if (!inserted) {
    // This company already has an order with this reference: an earlier
    // import, or this very envelope delivered a second time.
    const [existing] = await db.query<{ order_number: string }>("SELECT order_number FROM orders WHERE org_id = $1 AND source_ref = $2", [db.orgId, order.ref]);
    return { ...base, outcome: "already_imported", orderNumber: existing?.order_number, reason: `Already in your orders as ${existing?.order_number ?? "an earlier import"}; not saved again.` };
  }
  // The price from the file: a past sale keeps the price agreed at the time.
  await db.query(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, $2, x.product_id, x.quantity, x.unit_price
       FROM jsonb_to_recordset($3::jsonb) AS x (product_id integer, quantity integer, unit_price numeric)`,
    [db.orgId, inserted.order_id, JSON.stringify(order.lines.map((l) => ({ product_id: bySku.get(l.sku), quantity: l.quantity, unit_price: l.unitPrice })))],
  );
  return { ...base, outcome: "imported", orderNumber: inserted.order_number };
}

export type EnvelopeResult = "saved" | "refused" | "dropped";

// One envelope, start to finish. Throws only for errors worth retrying
// (the database or D1 could not be reached); the caller turns that into retry().
export async function processEnvelope(body: ImportMessage): Promise<EnvelopeResult> {
  const envelope: TenantEnvelope = body.tenant;
  const log = (event: string, fields: Record<string, unknown> = {}) => logEvent(envelope, event, { importId: body.importId, envelope: body.envelope, ...fields });

  // 1. Authority, now. The company and person come from the envelope the
  //    tool built from the verified token, never from the order data.
  const now = await currentTenant(envelope.orgId, envelope.userId, envelope.requestId);
  const route = now.ok ? now.ctx : await tenantRoute(envelope.orgId);
  if (!route) {
    // A company no longer in the registry: there is no database to write
    // to and nothing more to try. Logged, then dropped.
    log("import_envelope_dropped", { reason: "no_tenant_record" });
    return "dropped";
  }

  // Step 20: the company's plan, now (a cancellation may have happened
  // since the file was queued). Only asked when the person still may import.
  const plan = now.ok && now.ctx.role === "admin" ? await companyUsage(route).withinPlan(route.orgId) : null;

  return forTenant(route, "write", async (db) => {
    // 2. The import, seen through this company's row-level security.
    const [job] = await db.query<{ started_by: string; stopped_reason: string | null }>(
      "SELECT started_by, stopped_reason FROM imports WHERE org_id = $1 AND import_id = $2",
      [db.orgId, body.importId],
    );
    if (!job || job.started_by !== envelope.userId) {
      // Not this company's import (or not this person's): touch nothing.
      log("import_envelope_dropped", { reason: "import_not_found" });
      return "dropped";
    }

    const lost = !now.ok ? "is no longer a member of this company" : now.ctx.role !== "admin" ? "is no longer an admin of this company" : null;
    const overPlan = plan && !plan.ok ? overPlanReason(plan.usage) : null;
    if (lost || overPlan || job.stopped_reason) {
      const reason =
        job.stopped_reason ??
        (lost
          ? `Stopped: the person who started this import ${lost}, so the remaining orders were not written. A current admin can import the same file again; orders already saved are skipped.`
          : `Stopped: ${overPlan}, so the remaining orders were not written. Import the same file again next month or after upgrading; orders already saved are skipped.`);
      await db.query("UPDATE imports SET stopped_reason = $3 WHERE org_id = $1 AND import_id = $2 AND stopped_reason IS NULL", [db.orgId, body.importId, reason]);
      await recordOutcomes(db, body.importId, body.orders.map((o) => ({ ref: o.ref, outcome: "refused", rows: o.rows, reason })));
      log("import_envelope_refused", { reason: lost ? lost : overPlan ? "over_plan" : "already_stopped" });
      return "refused";
    }

    // 3 and 4. Each order behind a savepoint; outcomes written once.
    const done = new Set(
      (await db.query<{ order_ref: string }>("SELECT order_ref FROM import_outcomes WHERE org_id = $1 AND import_id = $2 AND order_ref = ANY($3::text[])", [
        db.orgId,
        body.importId,
        body.orders.map((o) => o.ref),
      ])).map((r) => r.order_ref),
    );
    const outcomes: Outcome[] = [];
    for (const order of body.orders) {
      if (done.has(order.ref)) continue; // this envelope was delivered before
      await db.query("SAVEPOINT one_order");
      try {
        outcomes.push(await saveOrder(db, envelope.userId, order));
        await db.query("RELEASE SAVEPOINT one_order");
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT one_order");
        // A check constraint or similar on THIS order's data: fail the order,
        // keep the others. Anything else (connection lost) is retried whole.
        const code = (error as { code?: string }).code ?? "";
        if (!code.startsWith("22") && !code.startsWith("23")) throw error;
        outcomes.push({ ref: order.ref, outcome: "failed", rows: order.rows, reason: "The database refused this order's values (for example a price or quantity out of range)." });
      }
    }
    await recordOutcomes(db, body.importId, outcomes);
    log("import_envelope_saved", { imported: outcomes.filter((o) => o.outcome === "imported").length, failed: outcomes.filter((o) => o.outcome === "failed").length });
    return "saved";
  });
}

// The dead-letter consumer: an envelope that failed every try. Record its
// orders as failed so the import still finishes, and never write orders.
export async function recordGaveUp(body: ImportMessage): Promise<void> {
  const route = await tenantRoute(body.tenant.orgId);
  if (!route) return;
  await forTenant(route, "write", async (db) => {
    const [job] = await db.query("SELECT 1 FROM imports WHERE org_id = $1 AND import_id = $2", [db.orgId, body.importId]);
    if (!job) return;
    await recordOutcomes(
      db,
      body.importId,
      body.orders.map((o) => ({ ref: o.ref, outcome: "failed", rows: o.rows, reason: "Could not be written after several tries (the database was unavailable). Import the same file again; orders already saved are skipped." })),
    );
  });
  logEvent(body.tenant, "import_envelope_gave_up", { importId: body.importId, envelope: body.envelope });
}

// The queue() entry point, split by queue. Every message is acked or retried
// on its own, so one envelope's trouble never replays the others.
export async function consumeImports(batch: MessageBatch<ImportMessage>): Promise<void> {
  const deadLetters = batch.queue.endsWith("-dlq");
  for (const message of batch.messages) {
    try {
      if (deadLetters) await recordGaveUp(message.body);
      else await processEnvelope(message.body);
      message.ack();
    } catch (error) {
      // Wait longer each time: 30 s, 60 s, 90 s... (a sleeping Neon branch
      // needs a moment; hammering it doesn't help).
      const delaySeconds = RETRY_BASE_SECONDS * message.attempts;
      console.error(JSON.stringify({ event: "import_envelope_retry", queue: batch.queue, attempts: message.attempts, delaySeconds, ...describeDbError(error) }));
      message.retry({ delaySeconds });
    }
  }
}
