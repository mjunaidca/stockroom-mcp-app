// Step 13: the year-end sales report Workflow (a Task from step 14).
// Registered for ONE caller: `tenant` comes from the verified token (src/platform/tenant.ts).
import { logEvent, toEnvelope, type TenantContext } from "../../platform/tenant";
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "../../platform/db";
import { span } from "../../platform/spans";
import { widget } from "../widgets";
import { APPROVAL_WAIT, runIsDead, closeReport, findReport, REPORT_STAGES, reportPeriod, reportText, reportView, runStatus, sendApproval, startReport, type ApprovalPayload, type ReportParams, type ReportRow } from "../sales-report";
import { clientSupportsTasks, taskFor } from "../tasks";
import { readOnly, databaseUnavailable, adminOnly } from "../../platform/server";
import { confirmFirst, confirmFields, type Sealed } from "../../platform/confirm";
import { chargeOf, NO_CHARGE } from "../../platform/billing/usage";
import { CONFIRM_SHARE, PLANS } from "../../platform/plans";
import type { RequestStateCodec } from "@modelcontextprotocol/server";

export function registerReportTools(server: McpServer, tenant: TenantContext, confirmations: RequestStateCodec<Sealed>): void {
  // Step 13: the year-end sales report, built in the background by the
  // SalesReportWorkflow (src/sales/sales-report.ts). start_sales_report records the
  // report and starts the run, then answers at once with the run ID;
  // get_report_status reads the report row (and Cloudflare's run status while
  // it is open); approve_report wakes a run waiting for approval.
  // One report, as get_report_status shows it and as a finished task's result
  // carries it (step 14).
  const cell = z.union([z.string(), z.number(), z.null()]);
  const reportSchema = z.object({
    run_id: z.string(),
    stage: z.enum(REPORT_STAGES),
    progress: z.string().nullable().describe("The step it is on or last finished."),
    period: z.object({ from: z.string(), to: z.string() }),
    started_at: z.string().describe("UTC."),
    started_by_you: z.boolean(),
    reason: z.string().nullable().describe("Why it stopped, for refused, expired, failed or cancelled."),
    run_status: z.string().nullable().describe("The background run's own status while the report is open (queued, running, waiting, errored...)."),
    summary: z
      .object({
        totals: z.object({ orders: z.number(), revenue: z.number(), average_order_value: z.number(), first_order: z.string().nullable(), last_order: z.string().nullable() }),
        months: z.array(z.record(z.string(), cell)),
        top_products: z.array(z.record(z.string(), cell)),
        top_customers: z.array(z.record(z.string(), cell)),
      })
      .nullable()
      .describe("PKR, frozen when the draft was saved. Null until the draft is ready."),
  });
  const startsJob = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
  const thisMonth = () => new Date().toISOString().slice(0, 7);
  // The ticket (CreateTaskResult) for a report this caller may follow, read
  // back from the row so tasks/get is guaranteed to find it (spec: a task
  // must exist before its ID is handed out). The SDK insists a tool with an
  // outputSchema returns structuredContent, so the ticket also carries the
  // step 13 fields; a Tasks client reads resultType and the task fields.
  const ticketFor = async (runId: string, period: { from: string; to: string }, alreadyRunning: boolean) => {
    const row = await forTenant(tenant, "read", (db) => findReport(db, tenant, runId)).catch(() => null);
    if (!row) return null;
    const { result: _result, error: _error, inputRequests: _questions, ...task } = taskFor(row, null, tenant);
    // An open report has no result yet; a just-closed one is read with tasks/get.
    return {
      resultType: "task" as const,
      ...task,
      content: [],
      structuredContent: { run_id: runId, period, already_running: alreadyRunning },
    };
  };
  server.registerTool(
    "start_sales_report",
    {
      title: "Start a year-end sales report",
      description:
        "Starts building the company's sales report for a year: totals, revenue by month, top 20 products and top 20 customers. It takes a minute or so and runs in the background, then waits for a company admin to approve it before it is published. " +
        "It answers at once with a run_id; nothing is ready yet when it returns. Follow it with get_report_status. " +
        "If a report for the same year is already being built or waiting for approval, it returns that one instead of starting another. " +
        "For quick numbers in the chat, use get_sales_summary instead.",
      inputSchema: z.object({
        year_ending: z
          .string()
          .regex(/^\d{4}-(0[1-9]|1[0-2])$/, "A month as YYYY-MM, such as 2026-11.")
          .optional()
          .describe("The last month of the year to report on, as YYYY-MM: 2026-11 covers December 2025 to November 2026. Leave out for the 12 months ending this month."),
        // Step 20: when a report takes a big share of the plan, the server
        // asks the user first; these carry the answer for clients without forms.
        ...confirmFields,
      }),
      outputSchema: z.object({
        run_id: z.string().describe("Pass this to get_report_status."),
        period: z.object({ from: z.string(), to: z.string() }).describe("Both days included."),
        already_running: z.boolean().describe("True if this is a report for the same year that was already being built; nothing new was started."),
        report: reportSchema.optional().describe("Only in the result of a finished task: the published report, in full."),
      }),
      annotations: startsJob,
      // Step 14: the TaskStatus widget follows the report as it is built.
      _meta: { ui: { resourceUri: widget("task-status").uri } },
    },
    async ({ year_ending, confirmation_code, confirm_text }, ctx) => {
      const period = reportPeriod(year_ending ?? thisMonth())!;
      // Step 20: a report is the costliest call (20 units). When that is a
      // big share of the company's month (on Free, 10%), ask first, saying
      // exactly what it uses. The meter already counted it; if the user says
      // no (or the client just shows the question), the units come back.
      const charge = chargeOf(ctx);
      if (charge && charge.units / charge.usage.limit >= CONFIRM_SHARE) {
        const u = charge.usage;
        const decision = await confirmFirst(ctx, tenant, confirmations, "start_sales_report", { year_ending: year_ending ?? null }, { confirmation_code, confirm_text }, {
          summary:
            `This year-end report (${period.from} to ${period.to}) uses ${charge.units} of the ${u.limit} units your ${PLANS[u.plan].name} plan includes this month ` +
            `(${Math.round((charge.units / u.limit) * 100)}%), leaving ${u.limit - u.used}, and ${u.reports} of ${u.reportLimit} year-end report${u.reportLimit === 1 ? "" : "s"}.`,
        });
        if (!decision.go) return decision.reply;
      }
      // Step 14: a client that declared Tasks on THIS request gets a ticket
      // instead of a run_id. Everyone else gets the step 13 answer.
      const wantsTask = clientSupportsTasks(ctx.mcpReq.envelope);
      let started;
      try {
        started = await forTenant(tenant, "write", (db) => startReport(db, tenant.userId, period));
        // Review fix (step 20): an open report whose run has died no longer
        // blocks its year. Close it as failed (with the reason), then start
        // a fresh one.
        if (started.alreadyRunning && (await runIsDead(started.runId, started.startedAt ?? new Date()))) {
          await closeReport(tenant.orgId, started.reportId, "failed", "Failed: its background run stopped before finishing. A new report for the same year was started in its place.");
          logEvent(tenant, "report_dead_run_closed", { runId: started.runId, reportId: started.reportId });
          started = await forTenant(tenant, "write", (db) => startReport(db, tenant.userId, period));
        }
      } catch (error) {
        return databaseUnavailable("start_sales_report", tenant, error);
      }
      const periodText = `${period.from} to ${period.to}`;
      if (started.alreadyRunning) {
        if (wantsTask) {
          const ticket = await ticketFor(started.runId, period, true);
          if (ticket) return ticket;
          // A colleague's open report this caller may not follow: no ticket,
          // just the plain answer below.
        }
        const whose = started.startedBy === tenant.userId ? "you started" : "a colleague started";
        return {
          content: [{ type: "text", text: `A report for ${periodText} that ${whose} is already open (run_id ${started.runId}); nothing new was started. Check it with get_report_status.` }],
          structuredContent: { run_id: started.runId, period, already_running: true },
          // Step 20: nothing was started, so nothing is charged.
          _meta: { [NO_CHARGE]: true },
        };
      }
      // Recorded first, started second. The params carry the tenant
      // envelope from the verified token; the run re-checks it every step.
      const params: ReportParams = { tenant: toEnvelope(tenant), reportId: started.reportId, from: period.from, to: period.to };
      try {
        // Step 17: a span, so the tool call's trace shows the Workflow start.
        // The run itself is its own invocation; its log lines carry the same
        // requestId (the envelope), which is how the two are joined.
        await span("workflow start", { "stockroom.workflow": "sales-report", "stockroom.run_id": started.runId }, () =>
          env.SALES_REPORT.create({ id: started.runId, params }),
        );
      } catch (error) {
        logEvent(tenant, "report_start_failed", { runId: started.runId, kind: error instanceof Error ? error.name : "unknown" });
        await closeReport(tenant.orgId, started.reportId, "failed", "Failed: the report could not be started. Nothing was built; start it again.").catch(() => {});
        return { content: [{ type: "text", text: "The report could not be started just now. Nothing was built. Try the same call again in a moment." }], isError: true };
      }
      logEvent(tenant, "report_started", {
        runId: started.runId,
        reportId: started.reportId,
        from: period.from,
        to: period.to,
        asTask: wantsTask,
        // Which extensions the client declared on this call (names only), so
        // the live log shows WHY a client did or didn't get a ticket.
        clientExtensions: Object.keys(
          ((ctx.mcpReq.envelope as Record<string, { extensions?: Record<string, unknown> }> | undefined)?.["io.modelcontextprotocol/clientCapabilities"]?.extensions) ?? {},
        ),
      });
      if (wantsTask) {
        const ticket = await ticketFor(started.runId, period, false);
        if (ticket) return ticket;
      }
      return {
        content: [
          {
            type: "text",
            text: `Report started for ${periodText} (run_id ${started.runId}). It is being built in the background, which usually takes under a minute; nothing is ready yet. Check with get_report_status in about 20 seconds.`,
          },
        ],
        structuredContent: { run_id: started.runId, period, already_running: false },
      };
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Check a year-end sales report",
      description:
        "Shows where a report started with start_sales_report is: its stage (collecting, awaiting_approval, published, refused, expired, failed or cancelled), the step it is on, the reason if it stopped, and once the draft is ready the totals, revenue by month and the top 5 products and customers. " +
        "Set detail to full for all 20 products and customers: use that, not get_sales_summary, when building a document or dashboard from the report, so it shows exactly the numbers that were approved. " +
        "Members see the reports they started and every published report; company admins see all of the company's reports. Leave out run_id for the latest one. While it says collecting, wait about 20 seconds before checking again. " +
        "Where the chat can draw screens, the report appears as a status card that updates itself while the report is built, then shows the totals and charts, so summarize rather than repeat every number.",
      inputSchema: z.object({
        run_id: z
          .string()
          .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,99}$/, "A run_id as start_sales_report returned it, such as rpt-1a2b...")
          .optional()
          .describe("The run_id start_sales_report returned. Leave out for the latest report."),
        detail: z
          .enum(["short", "full"])
          .default("short")
          .describe("short: top 5 products and customers (for a chat reply). full: all 20, for a document or dashboard."),
      }),
      outputSchema: reportSchema,
      annotations: readOnly,
      _meta: { ui: { resourceUri: widget("task-status").uri } },
    },
    async ({ run_id, detail }) => {
      let report: ReportRow | null;
      try {
        report = await forTenant(tenant, "read", (db) => findReport(db, tenant, run_id));
      } catch (error) {
        return databaseUnavailable("get_report_status", tenant, error);
      }
      if (!report) {
        // The same words for "doesn't exist", "another company's" and
        // "a colleague's you may not see": never confirm someone else's run.
        const text = run_id
          ? `You have no report ${run_id} in this company. Leave out run_id to see your latest report.`
          : "There is no sales report for you in this company yet. start_sales_report starts one.";
        return { content: [{ type: "text", text }], isError: true };
      }
      const run = await runStatus(report);
      const out = reportView(report, run, detail === "full", tenant.userId);
      return { content: [{ type: "text", text: reportText(report, out, run) }], structuredContent: out };
    },
  );

  // Step 13: the approval. The run is parked in step.waitForEvent; this tool
  // sends the event that wakes it. The tool checks the caller is an admin
  // NOW; the run checks again right before publishing, because the approval
  // and the publish can be far apart in time.
  server.registerTool(
    "approve_report",
    {
      title: "Approve a sales report for publishing",
      description:
        "Approves a year-end sales report whose draft is ready (get_report_status says awaiting_approval), so it is published to everyone in the company. Company admins only. " +
        "Show the user the report's totals from get_report_status first. The server then asks the user to type the report's last month (such as 2026-11) before publishing (step 16); pass confirmation_code and confirm_text only if a previous answer asked for them. " +
        `A draft nobody approves within ${APPROVAL_WAIT} expires unpublished. Publishing happens a few seconds after this call; confirm with get_report_status.`,
      inputSchema: z.object({
        run_id: z
          .string()
          .regex(/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,99}$/, "A run_id as start_sales_report returned it, such as rpt-1a2b...")
          .describe("The report's run_id, from start_sales_report or get_report_status."),
        ...confirmFields,
      }),
      outputSchema: z.object({
        run_id: z.string(),
        approval_sent: z.boolean(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ run_id, confirmation_code, confirm_text }, ctx) => {
      if (tenant.role !== "admin") return adminOnly("approve reports");
      let report: ReportRow | null;
      try {
        report = await forTenant(tenant, "read", (db) => findReport(db, tenant, run_id));
      } catch (error) {
        return databaseUnavailable("approve_report", tenant, error);
      }
      if (!report) {
        return { content: [{ type: "text", text: `You have no report ${run_id} in this company. get_report_status without a run_id shows the latest one.` }], isError: true };
      }
      // Only a finished draft can be approved. Cloudflare would hold an early
      // event until the run reaches its wait, which would approve numbers
      // nobody has seen yet.
      if (report.stage !== "awaiting_approval") {
        const why: Record<string, string> = {
          collecting: "is still being built; wait until get_report_status says awaiting_approval, show the user the totals, then approve",
          published: "is already published",
          refused: "was stopped and can't be published; start it again",
          expired: "expired without approval; start it again",
          failed: "did not finish; start it again",
          cancelled: "was cancelled; start it again",
        };
        return { content: [{ type: "text", text: `Report ${run_id} ${why[report.stage]}. Nothing was sent.` }], isError: true };
      }
      // Publishing can't be taken back, so the person types the last month.
      const month = String(report.period_to).slice(0, 7);
      const decision = await confirmFirst(ctx, tenant, confirmations, "approve_report", { run_id }, { confirmation_code, confirm_text }, {
        summary: `Publish the sales report for ${report.period_from} to ${report.period_to} to everyone in this company. A published report can't be withdrawn.`,
        typed: month,
      });
      if (!decision.go) return decision.reply;
      const payload: ApprovalPayload = { approverId: tenant.userId, requestId: tenant.requestId };
      try {
        await sendApproval(report.run_id, payload);
      } catch (error) {
        logEvent(tenant, "report_approval_failed", { runId: run_id, kind: error instanceof Error ? error.name : "unknown" });
        return { content: [{ type: "text", text: `The approval for report ${run_id} could not be delivered just now. Nothing was published. Try the same call again in a moment.` }], isError: true };
      }
      logEvent(tenant, "report_approval_sent", { runId: run_id, reportId: report.report_id });
      return {
        content: [{ type: "text", text: `Approval sent for report ${run_id}. It will be published in a few seconds, after a last check that you are still an admin; confirm with get_report_status.` }],
        structuredContent: { run_id, approval_sent: true },
      };
    },
  );
}
