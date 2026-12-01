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
import { forTenant } from "../platform/db";
import { cancelReport, findReport, markQuestionDismissed, QUESTION_DISMISSED, reportText, reportView, runStatus, sendApproval, type ApprovalPayload, type ReportRow, type RunStatus } from "./sales-report";
import { currentTenant, logEvent, type TenantContext } from "../platform/tenant";

// What our task handlers read from the SDK's request context.
interface TaskCtx {
  mcpReq: { envelope?: object; inputResponses?: Record<string, unknown> };
}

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
  inputRequests?: Record<string, { method: string; params: Record<string, unknown> }>;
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
//   awaiting_approval   -> input_required for an admin: "Publish this report?"
//                          working for anyone else ("waiting for an admin")
//   published           -> completed, result = the approved report
//   refused/expired/failed -> completed with isError: true
//   cancelled           -> cancelled, with who cancelled it and why
//
// Why not "failed" for a report that failed? The spec keeps `failed` for
// protocol (JSON-RPC) errors only. Our tool, called the ordinary way, answers
// a report that couldn't be built with a normal result marked isError, so the
// task does the same. A Workflow run that crashed mid-build (row still
// collecting, Cloudflare says errored) is the one real `failed`.
export function taskFor(r: ReportRow, run: RunStatus, viewer: { userId: string; role: "admin" | "member" }): DetailedTask {
  const base = {
    taskId: r.run_id,
    createdAt: r.started_at,
    lastUpdatedAt: r.updated_at,
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: POLL_INTERVAL_MS,
  };
  const view = reportView(r, run, true, viewer.userId);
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
      // Only an admin may approve, so only an admin is asked. Everyone else
      // sees the task waiting, and any admin can still use approve_report.
      // Not asked again once an admin closed the form ("not now").
      if (viewer.role === "admin" && r.summary && r.progress !== QUESTION_DISMISSED) {
        return { ...base, status: "input_required", statusMessage: "The draft is ready. Publish it?", inputRequests: { [PUBLISH_KEY]: publishQuestion(r) } };
      }
      return { ...base, status: "working", statusMessage: "The draft is ready and waits for a company admin to approve it (approve_report)." };
    case "published":
      return { ...base, status: "completed", statusMessage: "Approved and published.", result: toolResult(false) };
    case "refused":
    case "expired":
    case "failed":
      return { ...base, status: "completed", statusMessage: r.reason ?? "Nothing was published.", result: toolResult(true) };
    case "cancelled":
      return { ...base, status: "cancelled", statusMessage: r.reason ?? "Cancelled; nothing was published." };
  }
}

// The one question a report task ever asks. The key must stay unique for the
// task's life (spec), and a task asks it at most once, so a fixed key works.
export const PUBLISH_KEY = "publish";

// An ordinary elicitation form (the same trust rules as elicitation/create),
// with the numbers the admin is about to make visible to the whole company.
function publishQuestion(r: ReportRow) {
  const t = r.summary!.totals;
  return {
    method: "elicitation/create",
    params: {
      mode: "form",
      message:
        `Publish the sales report for ${r.period_from} to ${r.period_to}? ${t.orders} orders, revenue ${t.revenue} PKR, average order ${t.average_order_value} PKR. ` +
        "Once published, everyone in the company can see it. Choosing no cancels the report; closing this without answering leaves it waiting for an admin.",
      requestedSchema: {
        type: "object",
        properties: {
          publish: { type: "boolean", title: "Publish this report", description: "Yes publishes it to the whole company; no cancels it." },
        },
        required: ["publish"],
      },
    },
  };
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

// Advertise the extension in server/discover and answer tasks/get, tasks/update
// and tasks/cancel. Built per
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

  setHandler("tasks/get", { params: z.object({ taskId: z.string().max(100) }).passthrough() }, async (params: { taskId: string }, ctx: TaskCtx) => {
    requireTasks(ctx.mcpReq.envelope);
    const report = await visibleReport(tenant, params.taskId);
    if (!report) throw notFound();
    return taskFor(report, await runStatus(report), tenant);
  });

  // The answer to "Publish this report?". The spec says: acknowledge with an
  // empty result, and quietly ignore answers to questions that aren't open
  // (never asked, already answered, or not asked of THIS caller).
  setHandler("tasks/update", { params: z.object({ taskId: z.string().max(100) }).passthrough() }, async (params: { taskId: string }, ctx: TaskCtx) => {
    requireTasks(ctx.mcpReq.envelope);
    const report = await visibleReport(tenant, params.taskId);
    if (!report) throw notFound();
    // The SDK lifts inputResponses out of params into the context.
    const answer = ctx.mcpReq.inputResponses?.[PUBLISH_KEY] as { action?: string; content?: { publish?: unknown } } | undefined;
    // The question is open only while the draft waits, and only for an admin
    // (the role is fresh from D1 on every request, so a demoted admin's late
    // answer is ignored here).
    if (!answer || report.stage !== "awaiting_approval" || tenant.role !== "admin") return {};

    // Closed without answering: "not now". It keeps waiting; approve_report
    // can still publish it (Muhammad's pick B).
    if (answer.action === "cancel") {
      await markQuestionDismissed(tenant, report.report_id);
      logEvent(tenant, "report_task_question_dismissed", { runId: report.run_id });
      return {};
    }
    // An explicit no (declined, or yes-form with publish unticked) cancels.
    if (answer.action !== "accept" || answer.content?.publish !== true) {
      await cancelReport(tenant, report, "Cancelled: an admin chose not to publish it. Nothing was published.");
      logEvent(tenant, "report_task_declined", { runId: report.run_id, action: answer.action ?? "none" });
      return {};
    }
    // Authority at run time: the report may have waited days. The person who
    // asked for it must still be a member NOW, or it is cancelled with the
    // reason, instead of being published for someone who left.
    const starter = await currentTenant(tenant.orgId, report.started_by, tenant.requestId);
    if (!starter.ok) {
      await cancelReport(tenant, report, "Cancelled: the person who asked for this report is no longer a member of the company, so it was not published.");
      logEvent(tenant, "report_task_starter_gone", { runId: report.run_id });
      return {};
    }
    const payload: ApprovalPayload = { approverId: tenant.userId, requestId: tenant.requestId };
    try {
      await sendApproval(report.run_id, payload);
    } catch {
      throw new ProtocolError(ProtocolErrorCode.InternalError, "The approval could not be delivered just now. Nothing was published; answer again in a moment.");
    }
    logEvent(tenant, "report_approval_sent", { runId: report.run_id, reportId: report.report_id, via: "tasks/update" });
    return {};
  });

  // Cancel: the starter or an admin (findReport only shows an open report to
  // them; once published a report can't be cancelled any more, and the spec
  // lets a cancel of a finished task simply be acknowledged).
  setHandler("tasks/cancel", { params: z.object({ taskId: z.string().max(100) }).passthrough() }, async (params: { taskId: string }, ctx: TaskCtx) => {
    requireTasks(ctx.mcpReq.envelope);
    const report = await visibleReport(tenant, params.taskId);
    if (!report) throw notFound();
    const who = report.started_by === tenant.userId ? "the person who asked for it" : "a company admin";
    const cancelled = await cancelReport(tenant, report, `Cancelled by ${who}. Nothing was published.`);
    if (cancelled) logEvent(tenant, "report_cancelled", { runId: report.run_id, reportId: report.report_id });
    return {};
  });
}
