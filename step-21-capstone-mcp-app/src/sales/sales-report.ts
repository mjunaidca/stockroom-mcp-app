// Step 13: the year-end sales report, built by a Cloudflare Workflow.
//
// A Workflow is a recipe card with tick boxes: every step.do() that finishes
// gets its result saved by Cloudflare. If the run crashes, is redeployed or a
// step fails, the run starts again from the top, but finished steps hand back
// their saved result instantly instead of running again. So:
//   - all real work happens INSIDE step.do (code between steps may run again);
//   - a step's result (what it returns) is the only memory between steps;
//   - step names are fixed text, because they are the tick boxes;
//   - every step must be safe to run twice (a retry may follow a step that
//     did its work but failed to report back).
//
// The run for one report:
//   totals by month -> top products -> top customers -> save draft
//   -> wait for approval (up to 7 days) -> publish (after re-checking who
//      approved and who asked) | expire (nobody approved in time)
// The `reports` row in Neon (0012) is what people read; each step writes its
// name there as `progress`.
import { env, WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { forTenant, type TenantRoute, type TenantTx } from "../platform/db";
import { salesSummary, type SummaryResult } from "./orders";
import type { Row } from "./sales";
import { currentTenant, logEvent, tenantRoute, type TenantEnvelope } from "../platform/tenant";
import { companyUsage, overPlanReason } from "../platform/billing/usage";

// What start_sales_report hands the run (prompt 4). The company and the
// person come from the verified token, never from what the model typed.
export interface ReportParams {
  tenant: TenantEnvelope;
  reportId: number;
  from: string; // ISO date, included
  to: string; // ISO date, included
}

export interface ReportSummary {
  period: { from: string; to: string };
  totals: SummaryResult["totals"];
  months: Row[];
  top_products: Row[];
  top_customers: Row[];
}

export const TOP_N = 20;

// Every database step: 3 tries after the first, 10 s then 20 s then 40 s
// apart, and give up on one try after 2 minutes. Written out (instead of
// Cloudflare's default of 5 tries over about 5 minutes) so the run's
// behaviour is visible here. A Neon blip lasts seconds, not minutes.
export const DB_STEP: WorkflowStepConfig = {
  retries: { limit: 3, delay: "10 seconds", backoff: "exponential" },
  timeout: "2 minutes",
};

// The approval: approve_report sends this event to the run, and the run
// waits for it with step.waitForEvent. A waiting run uses no CPU and doesn't
// count toward the free plan's 100 running instances.
export const APPROVAL_EVENT = "report-approval";
export const APPROVAL_WAIT = "7 days";
export interface ApprovalPayload {
  approverId: string; // from the approver's verified token, never from tool input
  requestId: string;
}

// A run that must stop for good: the person lost the right, or the report
// row isn't there. That is an expected answer, not a crash, so a step RETURNS
// it instead of throwing. Two reasons: a throw would be retried (wrong: the
// person is still removed on the next try) and Cloudflare would record the
// run as errored, which tells an operator something broke when nothing did.
// The run reads the refusal, closes the report and ends normally, with
// stage "refused" in its output.
export interface Refusal {
  refused: string;
}
const refuse = (reason: string): Refusal => ({ refused: reason });
const isRefusal = (value: unknown): value is Refusal =>
  typeof value === "object" && value !== null && "refused" in value;

// Authority NOW, before the step touches data: is the person who asked for
// the report still a member of the company? The run can last days (the
// approval wait), and they may have been removed since (AGENTS.md).
async function starterRoute(params: ReportParams): Promise<TenantRoute | Refusal> {
  const now = await currentTenant(params.tenant.orgId, params.tenant.userId, params.tenant.requestId);
  if (!now.ok) return refuse("the person who asked for this report is no longer a member of the company, so it was not finished.");
  // Step 20: and is the company still within its plan? A cancellation while
  // the report waits stops it here, at the next step, instead of finishing
  // on a plan the company no longer has.
  const plan = await companyUsage(now.ctx).withinPlan(now.ctx.orgId);
  if (!plan.ok) return refuse(`${overPlanReason(plan.usage)}, so it was not finished.`);
  return now.ctx;
}

// Writes the step's name as progress. Idempotent: setting the same words
// twice leaves the row as it was. Only while the report is still collecting.
async function markProgress(route: TenantRoute, reportId: number, progress: string): Promise<Refusal | null> {
  const updated = await forTenant(route, "write", (db) =>
    db.query<{ report_id: number }>(
      `UPDATE reports SET progress = $3, updated_at = now()
        WHERE org_id = $1 AND report_id = $2 AND stage = 'collecting'
       RETURNING report_id`,
      [db.orgId, reportId, progress],
    ),
  );
  // Row-level security hides another company's report, so a run whose params
  // point at someone else's report finds nothing here and stops.
  return updated.length ? null : refuse("this report is not open in this company any more.");
}

// One summary section. Read only, so running it twice gives the same rows.
// The SAME query get_sales_summary uses, so the report and the chat can
// never disagree about a number.
async function section(params: ReportParams, progress: string, groupBy: "month" | "product" | "customer", limit: number): Promise<SummaryResult | Refusal> {
  const route = await starterRoute(params);
  if (isRefusal(route)) return route;
  const stopped = await markProgress(route, params.reportId, progress);
  if (stopped) return stopped;
  return salesSummary(route, { group_by: groupBy, from: params.from, to: params.to, limit });
}

// The draft: the numbers go in and the stage moves on, in one UPDATE that
// only applies while the report is still collecting. A second run of this
// step writes the same summary again (or nothing once the stage has moved).
export async function saveDraft(route: TenantRoute, reportId: number, summary: ReportSummary): Promise<void> {
  await forTenant(route, "write", (db) =>
    db.query(
      `UPDATE reports SET summary = $3::jsonb, stage = 'awaiting_approval', progress = 'waiting for approval', updated_at = now()
        WHERE org_id = $1 AND report_id = $2 AND stage IN ('collecting', 'awaiting_approval')`,
      [db.orgId, reportId, JSON.stringify(summary)],
    ),
  );
}

// The end of a run that did not succeed: stage `refused` or `failed`, with a
// reason a person can act on. Routed by the company alone (tenantRoute):
// the starter may be gone, and we still need to close the report.
export async function closeReport(orgId: string, reportId: number, stage: "refused" | "failed", reason: string): Promise<void> {
  const route = await tenantRoute(orgId);
  if (!route) return; // a company no longer in the registry: nothing to close
  await forTenant(route, "write", (db) =>
    db.query(
      `UPDATE reports SET stage = $3, reason = $4, updated_at = now()
        WHERE org_id = $1 AND report_id = $2 AND stage IN ('collecting', 'awaiting_approval')`,
      [db.orgId, reportId, stage, reason.slice(0, 300)],
    ),
  );
}

// Publish: one UPDATE that only applies while the draft is awaiting
// approval, so a second run of this step changes nothing.
export async function publishReport(route: TenantRoute, reportId: number, approverId: string): Promise<"published" | "already_published"> {
  const rows = await forTenant(route, "write", (db) =>
    db.query(
      `UPDATE reports SET stage = 'published', progress = 'published', approved_by = $3, decided_at = now(), updated_at = now()
        WHERE org_id = $1 AND report_id = $2 AND stage = 'awaiting_approval'
       RETURNING report_id`,
      [db.orgId, reportId, approverId],
    ),
  );
  return rows.length ? "published" : "already_published";
}

// Nobody approved within the wait: the draft stays for the record, unpublished.
export async function expireReport(orgId: string, reportId: number): Promise<void> {
  const route = await tenantRoute(orgId);
  if (!route) return;
  await forTenant(route, "write", (db) =>
    db.query(
      `UPDATE reports SET stage = 'expired', progress = NULL, reason = $3, decided_at = now(), updated_at = now()
        WHERE org_id = $1 AND report_id = $2 AND stage = 'awaiting_approval'`,
      [db.orgId, reportId, `Expired: nobody approved it within ${APPROVAL_WAIT}, so it was not published. Start it again if it is still needed.`],
    ),
  );
}

// ---- Approving, cancelling (step 13 tools and step 14 tasks) ----------------

// Wakes a run parked in "wait for approval". The approver comes from the
// verified token of whoever approved, never from tool input; the run checks
// again right before publishing that this person is still an admin.
export async function sendApproval(runId: string, payload: ApprovalPayload): Promise<void> {
  await (await env.SALES_REPORT.get(runId)).sendEvent({ type: APPROVAL_EVENT, payload });
}

// Step 14: cancel = the row says `cancelled` (with who and why), then the run
// is stopped. Row first: if stopping the run fails, every later step of the
// run finds the report no longer open and changes nothing (each UPDATE only
// applies to an open report). Returns false if the report had already closed.
export async function cancelReport(route: TenantRoute, report: Pick<ReportRow, "report_id" | "run_id">, reason: string): Promise<boolean> {
  const rows = await forTenant(route, "write", (db) =>
    db.query(
      `UPDATE reports SET stage = 'cancelled', progress = NULL, reason = $3, decided_at = now(), updated_at = now()
        WHERE org_id = $1 AND report_id = $2 AND stage IN ('collecting', 'awaiting_approval')
       RETURNING report_id`,
      [db.orgId, report.report_id, reason.slice(0, 300)],
    ),
  );
  if (!rows.length) return false;
  try {
    await (await env.SALES_REPORT.get(report.run_id)).terminate();
  } catch {
    // Already finished or unknown to Cloudflare: the row already says cancelled.
  }
  return true;
}

// Step 14: an admin closed the "Publish this report?" form without answering.
// That means "not now", not "no": the draft keeps waiting for approve_report.
// A task may ask a question only once (spec), so this marker in the progress
// field tells tasks/get not to ask again. No migration: progress is free text.
export const QUESTION_DISMISSED = "approval question dismissed";
export async function markQuestionDismissed(route: TenantRoute, reportId: number): Promise<void> {
  await forTenant(route, "write", (db) =>
    db.query(
      `UPDATE reports SET progress = $3, updated_at = now()
        WHERE org_id = $1 AND report_id = $2 AND stage = 'awaiting_approval'`,
      [db.orgId, reportId, QUESTION_DISMISSED],
    ),
  );
}

// ---- Starting and reading reports (the tools, prompt 4) ---------------------

// "The year ending November 2026" = 2025-12-01 to 2026-11-30, both included.
// yearEnding is YYYY-MM; null if the month doesn't exist.
export function reportPeriod(yearEnding: string): { from: string; to: string } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(yearEnding);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]); // 1..12
  if (month < 1 || month > 12) return null;
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  // Date.UTC rolls months over, so "month 0" of a year is December before it.
  const from = new Date(Date.UTC(year, month - 12, 1));
  const to = new Date(Date.UTC(year, month, 0)); // day 0 = last day of the month before
  return { from: iso(from), to: iso(to) };
}

export interface StartedReport {
  reportId: number;
  runId: string;
  // true when this company already had an unfinished report for the same
  // year: nothing new was started, this is the one already going.
  alreadyRunning: boolean;
  startedBy: string;
  // Only when alreadyRunning: when that open report was started.
  startedAt?: Date;
}

// The report row comes first, the run second (as step 12 saved the import
// before queueing), so the run always finds its row and the status tool
// works from the first second. The "one open report per company and year"
// guard is the database's (0012): two clicks at the same moment both try the
// INSERT, one wins, the other gets the winner's run back.
export async function startReport(db: TenantTx, userId: string, period: { from: string; to: string }): Promise<StartedReport> {
  const runId = `rpt-${crypto.randomUUID()}`;
  const [created] = await db.query<{ report_id: number }>(
    `INSERT INTO reports (org_id, run_id, started_by, period_from, period_to) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (org_id, period_from, period_to) WHERE stage IN ('collecting', 'awaiting_approval') DO NOTHING
     RETURNING report_id`,
    [db.orgId, runId, userId, period.from, period.to],
  );
  if (created) return { reportId: created.report_id, runId, alreadyRunning: false, startedBy: userId };
  const [open] = await db.query<{ report_id: number; run_id: string; started_by: string; started_at: Date }>(
    `SELECT report_id, run_id, started_by, started_at FROM reports
      WHERE org_id = $1 AND period_from = $2 AND period_to = $3 AND stage IN ('collecting', 'awaiting_approval')`,
    [db.orgId, period.from, period.to],
  );
  // The other report finished between our INSERT and this SELECT: rare; the
  // caller asks the user to try again.
  if (!open) throw new Error("report_race");
  return { reportId: open.report_id, runId: open.run_id, alreadyRunning: true, startedBy: open.started_by, startedAt: new Date(open.started_at) };
}

// Review fix (step 20, a bug since step 13): an open report row whose
// Workflow run has died (errored, terminated, finished without closing the
// row, or gone) used to block its period forever: start_sales_report kept
// answering "already running" while get_report_status told the user to
// start again. A run that can't be found is only called dead after a minute,
// so a run another call created a moment ago (not visible yet) is left alone.
export const MISSING_RUN_GRACE_MS = 60_000;

export async function runIsDead(runId: string, startedAt: Date, now = Date.now()): Promise<boolean> {
  try {
    const s = await (await env.SALES_REPORT.get(runId)).status();
    return s.status === "errored" || s.status === "terminated" || s.status === "complete";
  } catch {
    return now - startedAt.getTime() > MISSING_RUN_GRACE_MS;
  }
}

export type ReportStage = "collecting" | "awaiting_approval" | "published" | "refused" | "expired" | "failed" | "cancelled";
export const REPORT_STAGES = ["collecting", "awaiting_approval", "published", "refused", "expired", "failed", "cancelled"] as const;

export interface ReportRow {
  report_id: number;
  run_id: string;
  started_by: string;
  started_at: string;
  period_from: string;
  period_to: string;
  stage: ReportStage;
  progress: string | null;
  summary: ReportSummary | null;
  approved_by: string | null;
  decided_at: string | null;
  reason: string | null;
  updated_at: string;
}

// Who may see a report: the person who asked for it, the company's admins
// (they approve it), and once it is PUBLISHED every member of the company
// (that is what publishing means). Row-level security already limits it to
// this company; this adds the person. Leave runId out for the latest one.
export async function findReport(db: TenantTx, viewer: { userId: string; role: "admin" | "member" }, runId?: string): Promise<ReportRow | null> {
  const [row] = await db.query<ReportRow>(
    `SELECT report_id, run_id, started_by,
            to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_at,
            to_char(period_from, 'YYYY-MM-DD') AS period_from, to_char(period_to, 'YYYY-MM-DD') AS period_to,
            stage, progress, summary, approved_by,
            to_char(decided_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS decided_at, reason,
            to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
       FROM reports
      WHERE org_id = $1 AND ($2::text IS NULL OR run_id = $2) AND ($3 OR started_by = $4 OR stage = 'published')
      ORDER BY report_id DESC LIMIT 1`,
    [db.orgId, runId ?? null, viewer.role === "admin", viewer.userId],
  );
  return row ?? null;
}

// ---- Showing a report (get_report_status, and the Tasks result, step 14) ----

// Cloudflare's own view of a run, read only while the report is open.
export type RunStatus = { status: string; error: string | null } | null;

// What the model gets back about a report: small enough for a chat (the
// top 5 of each list) unless it asks for the full report (all 20), so a
// dashboard can be built from the report itself instead of fresh queries
// that could disagree with what was approved.
export function reportView(r: ReportRow, run: RunStatus, full: boolean, viewerId: string) {
  return {
    run_id: r.run_id,
    stage: r.stage,
    progress: r.progress,
    period: { from: r.period_from, to: r.period_to },
    started_at: r.started_at,
    started_by_you: r.started_by === viewerId,
    reason: r.reason,
    run_status: run?.status ?? null,
    summary: r.summary
      ? {
          totals: r.summary.totals,
          months: r.summary.months,
          top_products: full ? r.summary.top_products : r.summary.top_products.slice(0, 5),
          top_customers: full ? r.summary.top_customers : r.summary.top_customers.slice(0, 5),
        }
      : null,
  };
}
export type ReportView = ReturnType<typeof reportView>;

const NEXT_STEP: Record<ReportStage, string> = {
  collecting: "It is still being built. Check again in about 20 seconds.",
  awaiting_approval: `The draft is ready and waits for a company admin to approve it (approve_report) before it is published; it expires unpublished after ${APPROVAL_WAIT}.`,
  published: "It is approved and published.",
  refused: "It was stopped; nothing was published.",
  expired: "Nobody approved it in time; nothing was published. Start it again if it is still needed.",
  failed: "It did not finish; nothing was published. Start it again.",
  cancelled: "It was cancelled; nothing was published. Start it again if it is still needed.",
};

// The same report in words, for the text content block.
export function reportText(r: ReportRow, view: ReportView, run: RunStatus): string {
  const lines = [`Sales report ${r.run_id} for ${r.period_from} to ${r.period_to}: ${r.stage.replace("_", " ")}${r.progress ? ` (${r.progress})` : ""}.`];
  if (r.reason) lines.push(r.reason);
  if (r.stage === "collecting" && run?.status === "errored") lines.push("The background run stopped with an error; start the report again.");
  else lines.push(NEXT_STEP[r.stage]);
  if (view.summary) {
    const t = view.summary.totals;
    lines.push(`Totals: ${t.orders} orders, revenue ${t.revenue} PKR, average order ${t.average_order_value} PKR.`);
    lines.push(`Top products: ${view.summary.top_products.map((p) => `${p.name} (${p.revenue})`).join(", ")}.`);
    lines.push(`Top customers: ${view.summary.top_customers.map((c) => `${c.customer} (${c.revenue})`).join(", ")}.`);
  }
  return lines.join("\n");
}

// Cloudflare's view of the run, only while the report is open (it forgets
// finished runs after 3 days on the free plan, and the row already says
// everything about a closed report). Call it only after the row proved the
// run is this company's.
export async function runStatus(r: ReportRow): Promise<RunStatus> {
  if (r.stage !== "collecting" && r.stage !== "awaiting_approval") return null;
  try {
    const s = await (await env.SALES_REPORT.get(r.run_id)).status();
    return { status: s.status, error: s.error?.message ?? null };
  } catch {
    return null; // the run can't be found; the row still answers
  }
}

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep) {
    const params = event.payload;
    const log = (name: string, fields: Record<string, unknown> = {}) =>
      logEvent(params.tenant, name, { reportId: params.reportId, runId: event.instanceId, ...fields });

    // A refusal: close the report with the reason (its own step, so it is
    // retried if the database blips), and end the run normally.
    const stop = async (refusal: Refusal) => {
      await step.do("close report", DB_STEP, () => closeReport(params.tenant.orgId, params.reportId, "refused", `Refused: ${refusal.refused}`));
      log("report_refused", { reason: refusal.refused });
      return { reportId: params.reportId, stage: "refused" as const, reason: refusal.refused };
    };

    try {
      // Three read-only sections, each its own step: if "top customers"
      // fails, the retry (or a restart) does not redo the months or products.
      const months = await step.do("totals by month", DB_STEP, () => section(params, "totals by month", "month", 12));
      if (isRefusal(months)) return await stop(months);
      const products = await step.do("top products", DB_STEP, () => section(params, "top products", "product", TOP_N));
      if (isRefusal(products)) return await stop(products);
      const customers = await step.do("top customers", DB_STEP, () => section(params, "top customers", "customer", TOP_N));
      if (isRefusal(customers)) return await stop(customers);

      const drafted = await step.do("save draft", DB_STEP, async (): Promise<Refusal | null> => {
        const route = await starterRoute(params);
        if (isRefusal(route)) return route;
        await saveDraft(route, params.reportId, {
          period: { from: params.from, to: params.to },
          totals: months.totals,
          months: months.groups,
          top_products: products.groups,
          top_customers: customers.groups,
        });
        return null;
      });
      if (drafted) return await stop(drafted);
      log("report_draft_saved", { revenue: months.totals.revenue });

      // The run parks here, maybe for days. Nothing runs, nothing is billed
      // for CPU, and a redeploy doesn't lose it: Cloudflare wakes it when the
      // event arrives, or when the wait runs out (which throws).
      let approval: ApprovalPayload;
      try {
        approval = (await step.waitForEvent<ApprovalPayload>("wait for approval", { type: APPROVAL_EVENT, timeout: APPROVAL_WAIT })).payload;
      } catch {
        await step.do("expire report", DB_STEP, () => expireReport(params.tenant.orgId, params.reportId));
        log("report_expired");
        return { reportId: params.reportId, stage: "expired" as const };
      }

      // Authority NOW, right before the consequential action. The approval
      // may have been sent minutes or days ago; since then the approver may
      // have been demoted, or the person who asked removed. Re-read both
      // from D1 here, never trusting the role they had at the click.
      const outcome = await step.do("publish", DB_STEP, async () => {
        const approver = await currentTenant(params.tenant.orgId, approval.approverId, approval.requestId);
        if (!approver.ok || approver.ctx.role !== "admin") {
          return refuse("the person who approved it is no longer an admin of the company, so it was not published. A current admin can start the report again.");
        }
        const route = await starterRoute(params);
        if (isRefusal(route)) return route;
        return publishReport(route, params.reportId, approval.approverId);
      });
      if (isRefusal(outcome)) return await stop(outcome);
      log("report_published", { approverId: approval.approverId, outcome });
      return { reportId: params.reportId, stage: "published" as const };
    } catch (error) {
      // A real failure: a step that kept failing after its retries. Close the
      // report with a reason (in its own step, so it is retried too), then
      // rethrow so Cloudflare shows the run as errored: here something did break.
      const message = error instanceof Error ? error.message : String(error);
      const reason = "Failed: one of the report's steps kept failing after its retries (usually the database could not be reached). Start the report again; nothing was published.";
      await step.do("close report", DB_STEP, () => closeReport(params.tenant.orgId, params.reportId, "failed", reason));
      log("report_failed", { error: message.slice(0, 200) });
      throw error;
    }
  }
}
