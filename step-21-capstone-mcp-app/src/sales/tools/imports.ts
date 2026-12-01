// Step 12: background order imports through the queue.
// Registered for ONE caller: `tenant` comes from the verified token (src/platform/tenant.ts).
import { logEvent, toEnvelope, type TenantContext } from "../../platform/tenant";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "../../platform/db";
import { IMPORT_COLUMNS, IMPORT_MAX_BYTES, IMPORT_MAX_ROWS, importStatus, packEnvelopes, parseImport, recordImport, sendEnvelopes, stopImport, type ImportMessage } from "../imports";
import { readOnly, addsRecord, databaseUnavailable, adminOnly } from "../../platform/server";

export function registerImportTools(server: McpServer, tenant: TenantContext): void {
  // Step 12: load a company's past orders from an export file, in the
  // background (src/sales/imports.ts). The tool does only the quick part and
  // answers with an import ID; the queue() consumer below writes the orders.
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Import past orders from a CSV export",
      description:
        "Loads many PAST orders at once from a CSV export of the company's old system (for example a new customer's sales history). Company admins only. " +
        `The first row names the columns (any order, extra columns ignored): ${IMPORT_COLUMNS.join(", ")}. One row per order line; rows with the same order_ref are one order. ` +
        "Dates are YYYY-MM-DD, unit_price is the price agreed at the time and is kept as is. Customers and SKUs must already exist in the company; an order naming an unknown one fails with a reason and the rest still import. " +
        `At most ${IMPORT_MAX_ROWS} rows and ${IMPORT_MAX_BYTES / 1000} KB per call: split a bigger file into several calls, keeping each order's rows together. ` +
        "It answers at once with an import ID; the orders are written in the background over the next minute or so, so nothing is saved yet when it returns. Check progress with get_import_status. " +
        "Importing the same order_ref again never creates a second order, so re-running a file after fixing it is safe. For one new order, use create_order instead.",
      inputSchema: z.object({
        csv: z
          .string()
          .min(1)
          .max(IMPORT_MAX_BYTES)
          .describe("The CSV text, header row first. Pass the file's text exactly as the user gave it."),
      }),
      outputSchema: z.object({
        import_id: z.number().describe("Pass this to get_import_status."),
        rows: z.number(),
        orders: z.number().describe("Orders found in the file (rows grouped by order_ref)."),
        queued_orders: z.number().describe("Orders sent to be written in the background."),
        batches: z.number(),
        rejected_now: z.array(z.object({ order_ref: z.string(), rows: z.array(z.number()), reason: z.string() })).describe("Orders the file itself ruled out (at most 10 listed); they are not written."),
        rejected_count: z.number(),
      }),
      annotations: addsRecord,
    },
    async ({ csv }) => {
      if (tenant.role !== "admin") return adminOnly("import orders");
      const parsed = parseImport(csv, new Date(Date.now() + 86_400_000).toISOString().slice(0, 10));
      if (!parsed.ok) return { content: [{ type: "text", text: parsed.message }], isError: true };
      if (parsed.orders.length === 0) {
        const reasons = parsed.rejected.slice(0, 10).map((r) => `- ${r.ref}: ${r.reason}`).join("\n");
        return { content: [{ type: "text", text: `No order in the file can be imported, so nothing was started:\n${reasons}\nFix the file and call bulk_import_orders again.` }], isError: true };
      }
      const envelopes = packEnvelopes(parsed.orders);
      let importId: number;
      try {
        importId = await forTenant(tenant, "write", (db) => recordImport(db, tenant.userId, parsed, envelopes.length));
      } catch (error) {
        return databaseUnavailable("bulk_import_orders", tenant, error);
      }
      // Recorded first, queued second: the consumer must always find its import.
      const envelope = toEnvelope(tenant);
      try {
        await sendEnvelopes(
          env.ORDER_IMPORTS as Queue<ImportMessage>,
          envelopes.map((orders, i) => ({ tenant: envelope, importId, envelope: i + 1, orders })),
        );
      } catch (error) {
        logEvent(tenant, "import_queue_failed", { importId, kind: error instanceof Error ? error.name : "unknown" });
        // Review fix (step 20): if this fails too, say so in the log instead
        // of swallowing it; get_import_status then reports the import as
        // stalled after 15 minutes (src/sales/imports.ts).
        await forTenant(tenant, "write", (db) => stopImport(db, importId, "The orders could not be queued for writing. Nothing was written; run the import again.")).catch((stopError: unknown) =>
          logEvent(tenant, "import_stop_failed", { importId, kind: stopError instanceof Error ? stopError.name : "unknown" }),
        );
        return { content: [{ type: "text", text: `Import ${importId} could not be queued just now. Nothing was written. Try the same call again in a moment.` }], isError: true };
      }
      logEvent(tenant, "import_started", { importId, rows: parsed.rowCount, orders: parsed.orders.length, rejected: parsed.rejected.length, batches: envelopes.length });

      const rejected_now = parsed.rejected.slice(0, 10).map((r) => ({ order_ref: r.ref, rows: r.rows, reason: r.reason }));
      const rejectedText = parsed.rejected.length
        ? `\n${parsed.rejected.length} order${parsed.rejected.length === 1 ? "" : "s"} can't be imported as written:\n${rejected_now.map((r) => `- ${r.order_ref}: ${r.reason}`).join("\n")}${parsed.rejected.length > 10 ? `\n(and ${parsed.rejected.length - 10} more; get_import_status lists them)` : ""}`
        : "";
      const text =
        `Import ${importId} accepted: ${parsed.rowCount} rows, ${parsed.orders.length + parsed.rejected.length} orders. ` +
        `${parsed.orders.length} orders are queued in ${envelopes.length} batch${envelopes.length === 1 ? "" : "es"} and will be written in the background; nothing is saved yet. ` +
        `Check with get_import_status (import_id ${importId}) in a minute.${rejectedText}`;
      return {
        content: [{ type: "text", text }],
        structuredContent: {
          import_id: importId,
          rows: parsed.rowCount,
          orders: parsed.orders.length + parsed.rejected.length,
          queued_orders: parsed.orders.length,
          batches: envelopes.length,
          rejected_now,
          rejected_count: parsed.rejected.length,
        },
      };
    },
  );

  // Step 12: how an import is going, counted from the outcome slips each time.
  server.registerTool(
    "get_import_status",
    {
      title: "Check an order import",
      description:
        "Shows how an import started with bulk_import_orders is going: orders imported, already imported before (skipped), failed (with the kinds of failure and up to 10 examples with file row numbers and reasons), refused, and still waiting; and whether it is in progress, finished or stopped (with the reason). " +
        "Only imports the user started. Leave out import_id for their most recent one. While it says in_progress, wait about 30 seconds before checking again. " +
        "To fix failed orders, the user corrects those rows and imports the file again; orders already imported are skipped.",
      inputSchema: z.object({
        import_id: z.number().int().min(1).optional().describe("The import ID bulk_import_orders returned. Leave out for the user's latest import."),
      }),
      outputSchema: z.object({
        import_id: z.number(),
        started_at: z.string().describe("UTC."),
        state: z.enum(["in_progress", "finished", "stopped"]),
        stopped_reason: z.string().nullable(),
        rows: z.number(),
        orders: z.number(),
        imported: z.number(),
        already_imported: z.number().describe("Orders this company already had (same order_ref); not saved again."),
        failed: z.number(),
        refused: z.number().describe("Not attempted because the import was stopped."),
        waiting: z.number().describe("Orders not processed yet."),
        failure_kinds: z.array(z.object({ kind: z.string(), orders: z.number() })),
        failed_examples: z.array(z.object({ order_ref: z.string(), rows: z.array(z.number()), reason: z.string() })),
      }),
      annotations: readOnly,
    },
    async ({ import_id }) => {
      let status;
      try {
        status = await forTenant(tenant, "read", (db) => importStatus(db, tenant.userId, import_id));
      } catch (error) {
        return databaseUnavailable("get_import_status", tenant, error);
      }
      if (!status) {
        // The same words for "doesn't exist", "another company's" and
        // "another person's": the reply never confirms someone else's import.
        const text = import_id
          ? `You have no import ${import_id} in this company. Leave out import_id to see your latest import.`
          : "You haven't started an import in this company yet. bulk_import_orders starts one.";
        return { content: [{ type: "text", text }], isError: true };
      }
      const s = status;
      const head =
        s.state === "finished"
          ? `Import ${s.import_id} is finished.`
          : s.state === "stopped"
            ? `Import ${s.import_id} was stopped: ${s.stopped_reason}`
            : `Import ${s.import_id} is in progress: ${s.waiting} of ${s.orders} orders still waiting. Check again in about 30 seconds.`;
      const counts = `${s.imported} imported, ${s.already_imported} already imported before (skipped), ${s.failed} failed, ${s.refused} refused (${s.orders} orders from ${s.rows} rows).`;
      const kinds = s.failure_kinds.length ? `\nFailures by kind: ${s.failure_kinds.map((k) => `${k.kind} ${k.orders}`).join(", ")}.` : "";
      const examples = s.failed_examples.length
        ? `\n${s.failed > s.failed_examples.length ? `First ${s.failed_examples.length} of ${s.failed} failed orders` : "Failed orders"}:\n${s.failed_examples.map((f) => `- ${f.order_ref} (row${f.rows.length > 1 ? "s" : ""} ${f.rows.join(", ")}): ${f.reason}`).join("\n")}`
        : "";
      return { content: [{ type: "text", text: `${head}\n${counts}${kinds}${examples}` }], structuredContent: { ...s } };
    },
  );
}
