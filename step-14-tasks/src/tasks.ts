// Step 14: the MCP Tasks extension (io.modelcontextprotocol/tasks) on top of
// the step 13 sales report Workflow.
//
// A task is a ticket for work that outlives one request. start_sales_report
// hands a client that understands Tasks a ticket at once; the client then
// asks tasks/get "how is it going?" until the ticket is done. Nothing new is
// stored for this: the ticket number IS the Workflow run ID (rpt-<uuid>,
// random, so it can't be guessed), and every answer is read from the
// `reports` row in Neon, exactly like get_report_status. Any copy of the
// stateless Worker can answer for any ticket.
//
// Spec: https://github.com/modelcontextprotocol/ext-tasks (2026-07-28).
// SDK 2.4.0 has no server-side Tasks helper, so the methods are registered
// here by hand with setRequestHandler.
import { MissingRequiredClientCapabilityError, ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "./db";
import { findReport, reportText, reportView, runStatus, type ReportRow, type RunStatus } from "./sales-report";
import { logEvent, type TenantContext } from "./tenant";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";

// How often the client should ask. A report takes under a minute to build.
export const POLL_INTERVAL_MS = 5_000;
// How long a ticket stays readable: the 7-day approval wait plus a margin.
// The report row lives on in Neon after that, so get_report_status still works.
export const TASK_TTL_MS = 8 * 24 * 60 * 60 * 1000;

const RUN_ID = /^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,99}$/;

// The spec's Task shape, as tasks/get returns it (DetailedTask).
export type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";
export interface DetailedTask {
  taskId: string;
  status: TaskStatus;
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

// Did THIS request say "I understand tasks"? The spec checks per request,
// not per connection: a server MUST NOT hand a ticket to a client that didn't
// declare the extension on the request itself (ChatGPT, Claude Desktop).
// The SDK lifts the request's _meta envelope into ctx.mcpReq.envelope; an
// older (2025) request has none, so it never gets a ticket.
export function clientSupportsTasks(envelope: object | undefined): boolean {
  const caps = (envelope as Record<string, unknown> | undefined)?.["io.modelcontextprotocol/clientCapabilities"] as { extensions?: Record<string, unknown> } | undefined;
  return caps?.extensions?.[TASKS_EXTENSION] !== undefined;
}

// The report row, seen through the Tasks window.
//
//   collecting          -> working ("Building the report: top products")
//   awaiting_approval   -> working ("waiting for an admin") [prompt 4: input_required]
//   published           -> completed, result = the approved report
//   refused/expired/failed -> completed with isError: true
//
// Why not "failed" for a report that failed? The spec keeps `failed` for
// protocol (JSON-RPC) errors only. Our tool, called the ordinary way, answers
// a report that couldn't be built with a normal result marked isError, so the
// task does the same. A Workflow run that crashed mid-build (row still
// collecting, Cloudflare says errored) is the one real `failed`.
export function taskFor(r: ReportRow, run: RunStatus, viewerId: string): DetailedTask {
  const base = {
    taskId: r.run_id,
    createdAt: r.started_at,
    lastUpdatedAt: r.updated_at,
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: POLL_INTERVAL_MS,
  };
  const view = reportView(r, run, true, viewerId);
  const toolResult = (isError: boolean) => ({
    content: [{ type: "text", text: reportText(r, view, run) }],
    structuredContent: { run_id: r.run_id, period: view.period, already_running: false, report: view },
    ...(isError ? { isError: true } : {}),
  });
  switch (r.stage) {
    case "collecting":
      if (run?.status === "errored" || run?.status === "terminated") {
        return { ...base, status: "failed", statusMessage: "The background run stopped before the report was built.", error: { code: ProtocolErrorCode.InternalError, message: "The report run stopped unexpectedly; start the report again." } };
      }
      return { ...base, status: "working", statusMessage: `Building the report${r.progress ? `: ${r.progress}` : ""}.` };
    case "awaiting_approval":
      return { ...base, status: "working", statusMessage: "The draft is ready and waits for a company admin to approve it (approve_report)." };
    case "published":
      return { ...base, status: "completed", statusMessage: "Approved and published.", result: toolResult(false) };
    case "refused":
    case "expired":
    case "failed":
      return { ...base, status: "completed", statusMessage: r.reason ?? "Nothing was published.", result: toolResult(true) };
  }
}

// The same words for "no such ticket", "another company's" and "a
// colleague's you may not see" (spec: -32602 Invalid params).
const notFound = () => new ProtocolError(ProtocolErrorCode.InvalidParams, "Failed to retrieve task: Task not found");

// A ticket the caller may see, or null. Row-level security keeps it inside
// the caller's company (the wall); findReport adds the person (the door):
// the starter, the company's admins, or anyone once it is published.
export async function visibleReport(tenant: TenantContext, taskId: string): Promise<ReportRow | null> {
  if (!RUN_ID.test(taskId)) return null;
  try {
    return await forTenant(tenant, "read", (db) => findReport(db, tenant, taskId));
  } catch (error) {
    logEvent(tenant, "task_lookup_failed", { kind: error instanceof Error ? error.name : "unknown" });
    throw new ProtocolError(ProtocolErrorCode.InternalError, "The sales database could not be reached just now. Ask again in a moment.");
  }
}

// Advertise the extension in server/discover and answer tasks/get. Built per
// request for THIS caller, like every tool: the tenant is the verified one.
export function registerTasks(server: McpServer, tenant: TenantContext): void {
  server.server.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } });

  const requireTasks = (envelope: object | undefined) => {
    if (!clientSupportsTasks(envelope)) {
      throw new MissingRequiredClientCapabilityError({ requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } } });
    }
  };

  // The SDK types only the core methods; the Tasks methods are an extension,
  // registered with our own params schema (the SDK allows this for them).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- extension method, not in the SDK's typed method map
  const setHandler = server.server.setRequestHandler.bind(server.server) as any;

  setHandler("tasks/get", { params: z.object({ taskId: z.string().max(100) }).passthrough() }, async (params: { taskId: string }, ctx: { mcpReq: { envelope?: object } }) => {
    requireTasks(ctx.mcpReq.envelope);
    const report = await visibleReport(tenant, params.taskId);
    if (!report) throw notFound();
    return taskFor(report, await runStatus(report), tenant.userId);
  });
}
