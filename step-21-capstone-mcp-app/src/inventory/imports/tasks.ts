// Step 21: MCP Tasks for CSV imports (the Step 14 pattern, backed by the
// Queue and the imports table instead of a Workflow). An import is real
// long-running work: a 5,000-row price list takes 50 queue batches. A client
// that supports the Tasks extension gets a task ticket from
// import_inventory_file and follows it with tasks/get, or stops it with
// tasks/cancel. Every other client (claude.ai and ChatGPT today) gets the
// plain result and follows it with check_import: the fallback is the same
// data, read the same way (./status.ts).
//
// The task id is "imp-<import id>". Import ids are per company in practice
// (row-level security), so an id another company uses names nothing here:
// tasks/get answers "not found" in the same words for a task nobody has.
import { MissingRequiredClientCapabilityError, ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../../platform/db";
import { atLeast, logEvent, type TenantContext } from "../../platform/tenant";
import { importStatus, statusResult, type ImportStatus } from "./status";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
export const POLL_INTERVAL_MS = 5_000;
// How long the server keeps answering about a task: a month (the import's
// rows stay in the database for check_import long after).
export const TASK_TTL_MS = 31 * 24 * 60 * 60 * 1000;
const TASK_ID = /^imp-([1-9][0-9]{0,9})$/;

export type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

interface TaskCtx {
  mcpReq: { envelope?: object };
}

export function clientSupportsTasks(envelope: object | undefined): boolean {
  const caps = (envelope as Record<string, unknown> | undefined)?.["io.modelcontextprotocol/clientCapabilities"] as { extensions?: Record<string, unknown> } | undefined;
  return caps?.extensions?.[TASKS_EXTENSION] !== undefined;
}

export const taskIdFor = (importId: number) => `imp-${importId}`;

export function taskFor(s: ImportStatus) {
  const base = { taskId: taskIdFor(s.importId), createdAt: s.startedAt, lastUpdatedAt: s.updatedAt, ttlMs: TASK_TTL_MS, pollIntervalMs: POLL_INTERVAL_MS };
  switch (s.state) {
    case "in_progress":
      return { ...base, status: "working" as TaskStatus, statusMessage: `Importing: ${s.rows - s.counts.waiting} of ${s.rows} rows done.` };
    case "finished":
      return { ...base, status: "completed" as TaskStatus, statusMessage: "Finished.", result: statusResult(s) };
    case "stopped":
      return s.stoppedReason?.startsWith("Cancelled")
        ? { ...base, status: "cancelled" as TaskStatus, statusMessage: s.stoppedReason }
        : // Stopped for another reason (the importer was removed or demoted,
          // or a batch kept failing): the task FAILED, so a client that only
          // reads the status doesn't take it for a success (Codex round 2).
          { ...base, status: "failed" as TaskStatus, statusMessage: s.stoppedReason ?? "Stopped.", error: { code: ProtocolErrorCode.InternalError, message: `The import stopped: ${s.stoppedReason ?? "unknown reason"} Call check_import for the rows.` } };
    case "stalled":
      return { ...base, status: "failed" as TaskStatus, statusMessage: "Nothing was written for 15 minutes.", error: { code: ProtocolErrorCode.InternalError, message: "The import stalled: run the same file again (rows already imported are skipped)." } };
  }
}

// The same words for "no such task" and "another company's task".
const notFound = () => new ProtocolError(ProtocolErrorCode.InvalidParams, "Failed to retrieve task: Task not found");

async function visible(tenant: TenantContext, taskId: string): Promise<ImportStatus | null> {
  const m = TASK_ID.exec(taskId);
  // Imports are an admin's business (SPEC.md 5): a member sees no import tasks.
  if (!m || !atLeast(tenant.role, "admin")) return null;
  try {
    return await importStatus(tenant, Number(m[1]));
  } catch (error) {
    logEvent(tenant, "task_lookup_failed", { kind: error instanceof Error ? error.name : "unknown" });
    throw new ProtocolError(ProtocolErrorCode.InternalError, "The database could not be reached just now. Ask again in a moment.");
  }
}

export function registerImportTasks(server: McpServer, tenant: TenantContext): void {
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } });
  const requireTasks = (envelope: object | undefined) => {
    if (!clientSupportsTasks(envelope)) throw new MissingRequiredClientCapabilityError({ requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } } });
  };
  // setRequestHandler for extension methods has no typed overload in SDK
  // 2.4.0 (Step 14 used the same cast); the params are checked by zod below.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const setHandler = server.server.setRequestHandler.bind(server.server) as any;
  const params = { params: z.object({ taskId: z.string().max(100) }).passthrough() };

  setHandler("tasks/get", params, async (p: { taskId: string }, ctx: TaskCtx) => {
    requireTasks(ctx.mcpReq.envelope);
    const s = await visible(tenant, p.taskId);
    if (!s) throw notFound();
    return taskFor(s);
  });

  // An import asks nothing mid-run, so there is nothing to answer.
  setHandler("tasks/update", params, async (p: { taskId: string }, ctx: TaskCtx) => {
    requireTasks(ctx.mcpReq.envelope);
    if (!(await visible(tenant, p.taskId))) throw notFound();
    return {};
  });

  // Cancel: the batches already written stay written (each was its own
  // transaction); every batch still queued finds the run stopped and records
  // its rows as refused (src/inventory/imports/consumer.ts).
  setHandler("tasks/cancel", params, async (p: { taskId: string }, ctx: TaskCtx) => {
    requireTasks(ctx.mcpReq.envelope);
    const s = await visible(tenant, p.taskId);
    if (!s) throw notFound();
    if (s.state === "in_progress") {
      await forTenant(tenant, "write", (tx) =>
        tx.query("UPDATE imports SET stopped_reason = $3 WHERE org_id = $1 AND import_id = $2 AND finished_at IS NULL AND stopped_reason IS NULL", [
          tx.orgId,
          s.importId,
          "Cancelled by an admin; rows not yet imported were skipped.",
        ]),
      );
      logEvent(tenant, "import_cancelled", { importId: s.importId });
    }
    return {};
  });
}
