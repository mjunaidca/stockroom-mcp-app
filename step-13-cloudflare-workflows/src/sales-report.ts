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
// (prompt 5 adds: wait for approval -> re-check -> publish).
// The `reports` row in Neon (0012) is what people read; each step writes its
// name there as `progress`.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { forTenant, type TenantRoute } from "./db";
import { salesSummary, type SummaryResult } from "./orders";
import type { Row } from "./sales";
import { currentTenant, logEvent, tenantRoute, type TenantEnvelope } from "./tenant";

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

// A run that must stop for good, without retries: the person lost the right,
// or the report row isn't there. The message carries REFUSED: so the catch
// below can tell it from a step that simply kept failing.
const REFUSED = "REFUSED: ";
function refuse(reason: string): never {
  throw new NonRetryableError(REFUSED + reason, "ReportRefused");
}

// Authority NOW, before the step touches data: is the person who asked for
// the report still a member of the company? The run can last days (the
// approval wait), and they may have been removed since (AGENTS.md).
async function starterRoute(params: ReportParams): Promise<TenantRoute> {
  const now = await currentTenant(params.tenant.orgId, params.tenant.userId, params.tenant.requestId);
  if (!now.ok) refuse("the person who asked for this report is no longer a member of the company, so it was not finished.");
  return now.ctx;
}

// Writes the step's name as progress. Idempotent: setting the same words
// twice leaves the row as it was. Only while the report is still collecting.
async function markProgress(route: TenantRoute, reportId: number, progress: string): Promise<void> {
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
  if (!updated.length) refuse("this report is not open in this company any more.");
}

// One summary section. Read only, so running it twice gives the same rows.
// The SAME query get_sales_summary uses, so the report and the chat can
// never disagree about a number.
async function section(params: ReportParams, progress: string, groupBy: "month" | "product" | "customer", limit: number): Promise<SummaryResult> {
  const route = await starterRoute(params);
  await markProgress(route, params.reportId, progress);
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

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep) {
    const params = event.payload;
    const log = (name: string, fields: Record<string, unknown> = {}) =>
      logEvent(params.tenant, name, { reportId: params.reportId, runId: event.instanceId, ...fields });

    try {
      // Three read-only sections, each its own step: if "top customers"
      // fails, the retry (or a restart) does not redo the months or products.
      const months = await step.do("totals by month", DB_STEP, () => section(params, "totals by month", "month", 12));
      const products = await step.do("top products", DB_STEP, () => section(params, "top products", "product", TOP_N));
      const customers = await step.do("top customers", DB_STEP, () => section(params, "top customers", "customer", TOP_N));

      await step.do("save draft", DB_STEP, async () => {
        const route = await starterRoute(params);
        await saveDraft(route, params.reportId, {
          period: { from: params.from, to: params.to },
          totals: months.totals,
          months: months.groups,
          top_products: products.groups,
          top_customers: customers.groups,
        });
      });
      log("report_draft_saved", { revenue: months.totals.revenue });
      return { reportId: params.reportId, stage: "awaiting_approval" as const };
    } catch (error) {
      // A step that kept failing after its retries, or a refusal. Close the
      // report with a reason (in its own step, so it is retried too), then
      // rethrow so Cloudflare shows the run as errored.
      // A step's error comes back from Cloudflare's store as text, sometimes
      // with the error's name in front, so look for the marker anywhere.
      const message = error instanceof Error ? error.message : String(error);
      const at = message.indexOf(REFUSED);
      const refused = at >= 0;
      const reason = refused
        ? `Refused: ${message.slice(at + REFUSED.length)}`
        : "Failed: one of the report's steps kept failing after its retries (usually the database could not be reached). Start the report again; nothing was published.";
      await step.do("close report", DB_STEP, () => closeReport(params.tenant.orgId, params.reportId, refused ? "refused" : "failed", reason));
      log(refused ? "report_refused" : "report_failed", { error: message.slice(0, 200) });
      throw error;
    }
  }
}
