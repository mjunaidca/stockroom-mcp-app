// Step 13: the report Workflow, run for real in the local Workflows engine
// (introspectWorkflowInstance from cloudflare:test lets a test fake a failing
// step and skip retry waits). What must hold:
// - a run adds up the year in saved steps and leaves a draft awaiting approval
//   (approval and publishing: report-approval.test.ts),
//   with the same numbers get_sales_summary gives;
// - a step that fails a few times is retried and the run still finishes;
// - a step that keeps failing closes the report as failed, with a reason;
// - a starter who was removed gets the report refused, with nothing added up;
// - a run can't touch another company's report, even with forged params;
// - a dedicated company's report is built and saved in its own database.
// The tools that start runs come in prompt 4; here the test plants the
// report row itself, as start_sales_report will.
import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { seedCompany, setTier, withTestDb, type TestDb } from "./sales-db";
import { newUser, type TestUser } from "./users";
import type { ReportParams, ReportSummary } from "../src/sales/sales-report";

const FROM = "2025-12-01";
const TO = "2026-11-30";

async function plantReport(user: TestUser, which: TestDb = "shared"): Promise<number> {
  return withTestDb(async (db) => {
    const { rows } = await db.query<{ report_id: number }>(
      `INSERT INTO reports (org_id, run_id, started_by, period_from, period_to) VALUES ($1, $2, $3, $4, $5) RETURNING report_id`,
      [user.orgId, `planted-${crypto.randomUUID()}`, user.userId, FROM, TO],
    );
    return rows[0]!.report_id;
  }, which);
}

const reportRow = (orgId: string, reportId: number, which: TestDb = "shared") =>
  withTestDb(
    async (db) =>
      (
        await db.query<{ stage: string; progress: string | null; reason: string | null; summary: ReportSummary | null }>(
          "SELECT stage, progress, reason, summary FROM reports WHERE org_id = $1 AND report_id = $2",
          [orgId, reportId],
        )
      ).rows[0],
    which,
  );

const paramsFor = (user: TestUser, reportId: number): ReportParams => ({
  tenant: { orgId: user.orgId, userId: user.userId, requestId: `test-${crypto.randomUUID()}` },
  reportId,
  from: FROM,
  to: TO,
});

// Starts a run with an introspector attached, so the test can fake failures
// before it starts and wait for it to end.
async function run(params: ReportParams, setup?: Parameters<Awaited<ReturnType<typeof introspectWorkflowInstance>>["modify"]>[0]) {
  const id = `test-${crypto.randomUUID()}`;
  const instance = await introspectWorkflowInstance(env.SALES_REPORT, id);
  await instance.modify(async (m) => {
    await m.disableRetryDelays(); // the retries still happen, just without the 10 s waits
    if (setup) await setup(m);
  });
  await env.SALES_REPORT.create({ id, params });
  return instance;
}

async function seededUser(name: string, which: TestDb = "shared") {
  const user = await newUser(name);
  if (which === "indus") await setTier(user.orgId, "dedicated");
  await seedCompany(user.orgId, which);
  return user;
}

describe("a report run", () => {
  it("adds up the year in steps and leaves a draft awaiting approval", async () => {
    const user = await seededUser("report-ok");
    const reportId = await plantReport(user);
    await using instance = await run(paramsFor(user, reportId));
    // The run then parks, waiting for an approval (report-approval.test.ts).
    await instance.waitForStepResult({ name: "save draft" });

    const row = await reportRow(user.orgId, reportId);
    expect(row).toMatchObject({ stage: "awaiting_approval", progress: "waiting for approval", reason: null });
    const summary = row!.summary!;
    expect(summary.period).toEqual({ from: FROM, to: TO });
    expect(summary.months).toHaveLength(12);
    expect(summary.top_products.length).toBeGreaterThan(0);
    expect(summary.top_customers.length).toBeGreaterThan(0);

    // The same numbers the database gives when asked directly.
    const [direct] = await withTestDb(async (db) =>
      (
        await db.query<{ revenue: number; orders: number }>(
          `SELECT round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue, count(DISTINCT o.order_id)::int AS orders
             FROM orders o JOIN order_items i USING (org_id, order_id)
            WHERE o.org_id = $1 AND o.order_date BETWEEN $2 AND $3`,
          [user.orgId, FROM, TO],
        )
      ).rows,
    );
    expect(summary.totals.revenue).toBe(direct!.revenue);
    expect(summary.totals.orders).toBe(direct!.orders);
    const monthsTotal = summary.months.reduce((sum, m) => sum + Number(m.revenue), 0);
    expect(Math.round(monthsTotal)).toBe(Math.round(direct!.revenue));
  });

  it("retries a step that fails twice, and the run still finishes", async () => {
    const user = await seededUser("report-retry");
    const reportId = await plantReport(user);
    await using instance = await run(paramsFor(user, reportId), (m) => m.mockStepError({ name: "top products" }, new Error("Neon blip"), 2));
    await instance.waitForStepResult({ name: "save draft" });
    expect((await reportRow(user.orgId, reportId))!.stage).toBe("awaiting_approval");
  });

  it("closes the report as failed when a step keeps failing after its retries", async () => {
    const user = await seededUser("report-fail");
    const reportId = await plantReport(user);
    // 1 try + 3 retries (DB_STEP), all failing.
    await using instance = await run(paramsFor(user, reportId), (m) => m.mockStepError({ name: "top customers" }, new Error("Neon is down"), 4));
    await instance.waitForStatus("errored");
    const row = await reportRow(user.orgId, reportId);
    expect(row).toMatchObject({ stage: "failed", summary: null });
    expect(row!.reason).toMatch(/^Failed: .*kept failing/);
  });
});

describe("authority and isolation", () => {
  it("refuses the report when the person who asked was removed from the company", async () => {
    const user = await seededUser("report-removed");
    const reportId = await plantReport(user);
    await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?`).bind(user.userId, user.orgId).run();
    await using instance = await run(paramsFor(user, reportId));
    // A refusal is an expected answer, not a crash: the run ends normally.
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toMatchObject({ stage: "refused" });
    const row = await reportRow(user.orgId, reportId);
    expect(row).toMatchObject({ stage: "refused", summary: null, progress: null });
    expect(row!.reason).toMatch(/no longer a member/);
  });

  it("a run whose params point at another company's report changes nothing there", async () => {
    const a = await seededUser("report-forger");
    const b = await seededUser("report-victim");
    const victimReport = await plantReport(b);
    // A's real company and person, B's report number.
    await using instance = await run(paramsFor(a, victimReport));
    // A refusal is an expected answer, not a crash: the run ends normally.
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toMatchObject({ stage: "refused" });
    expect(await reportRow(b.orgId, victimReport)).toMatchObject({ stage: "collecting", progress: null, summary: null, reason: null });
  });

  it("builds and saves a dedicated company's report in its own database", async () => {
    const user = await seededUser("report-indus", "indus");
    const reportId = await plantReport(user, "indus");
    await using instance = await run(paramsFor(user, reportId));
    await instance.waitForStepResult({ name: "save draft" });
    const row = await reportRow(user.orgId, reportId, "indus");
    expect(row!.stage).toBe("awaiting_approval");
    expect(row!.summary!.totals.orders).toBeGreaterThan(0);
    // And nothing about it in the shared database.
    expect(await reportRow(user.orgId, reportId, "shared")).toBeUndefined();
  });
});
