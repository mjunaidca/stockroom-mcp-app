// Step 13: waiting for an admin's approval, and publishing. What must hold:
// - an admin approves a finished draft through approve_report, and the run
//   publishes it; then every member of the company can see it;
// - a member can't approve, and nobody can approve a draft that isn't ready;
// - another company's admin can't approve (same words as a missing run);
// - authority at run time: an approver demoted between approving and
//   publishing, or a starter removed meanwhile, means nothing is published;
// - nobody approves in time: the report expires unpublished.
import { env } from "cloudflare:workers";
import { introspectWorkflow, introspectWorkflowInstance } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { callConfirmed, callTool, refillWrites } from "./helpers";
import { seedCompany, withTestDb } from "./sales-db";
import { joinCompany, newUser, type TestUser } from "./users";
import { APPROVAL_EVENT, type ReportParams } from "../src/sales/sales-report";

const FROM = "2025-12-01";
const TO = "2026-11-30";

let admin: TestUser;
beforeEach(async () => {
  admin = await newUser("approve-admin");
  await seedCompany(admin.orgId);
  await refillWrites(admin);
});

const row = (orgId: string, runId: string) =>
  withTestDb(async (db) =>
    (
      await db.query<{ stage: string; approved_by: string | null; reason: string | null; summary: unknown }>(
        "SELECT stage, approved_by, reason, summary FROM reports WHERE org_id = $1 AND run_id = $2",
        [orgId, runId],
      )
    ).rows[0],
  );
const setRole = (user: TestUser, role: string) =>
  env.DB.prepare(`UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?`).bind(role, user.userId, user.orgId).run();
const removeMember = (user: TestUser) =>
  env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?`).bind(user.userId, user.orgId).run();

async function startViaTool(as: TestUser) {
  const reply = await callTool("start_sales_report", { year_ending: "2026-11" }, as);
  return (reply.result!.structuredContent as { run_id: string }).run_id;
}

describe("approve_report through /mcp", () => {
  it("an admin approves the finished draft, the run publishes it, and every member can then see it", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const runId = await startViaTool(admin);
    const [instance] = await workflow.get();
    // The draft is saved; the run parks in step.waitForEvent next.
    await instance!.waitForStepResult({ name: "save draft" });

    const reply = await callConfirmed("approve_report", { run_id: runId }, admin);
    expect(reply.result!.structuredContent).toEqual({ run_id: runId, approval_sent: true });
    await instance!.waitForStatus("complete");
    expect(await instance!.getOutput()).toMatchObject({ stage: "published" });
    expect(await row(admin.orgId, runId)).toMatchObject({ stage: "published", approved_by: admin.userId });

    // Published = visible to every member, not only the starter and admins.
    const member = await joinCompany(await newUser("approve-reader"), admin.orgId, "member");
    const seen = await callTool("get_report_status", { run_id: runId }, member);
    expect(seen.result!.structuredContent).toMatchObject({ run_id: runId, stage: "published" });

    // Approving again changes nothing.
    const again = await callConfirmed("approve_report", { run_id: runId }, admin);
    expect(JSON.stringify(again.result!.content)).toContain("is already published");
  });

  it("a member can't approve", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const runId = await startViaTool(admin);
    const [instance] = await workflow.get();
    await instance!.waitForStepResult({ name: "save draft" });
    const member = await joinCompany(await newUser("approve-member"), admin.orgId, "member");
    await refillWrites(member);
    const reply = await callConfirmed("approve_report", { run_id: runId }, member);
    expect(JSON.stringify(reply.result!.content)).toContain("Permission denied (403)");
    expect((await row(admin.orgId, runId))!.stage).toBe("awaiting_approval");
  });

  it("refuses to approve a draft that isn't ready yet, so nobody approves numbers they haven't seen", async () => {
    const runId = `rpt-${crypto.randomUUID()}`;
    await withTestDb((db) =>
      db.query("INSERT INTO reports (org_id, run_id, started_by, period_from, period_to) VALUES ($1, $2, $3, $4, $5)", [admin.orgId, runId, admin.userId, FROM, TO]),
    );
    const reply = await callConfirmed("approve_report", { run_id: runId }, admin);
    expect(reply.result!.isError).toBe(true);
    expect(JSON.stringify(reply.result!.content)).toContain("is still being built");
  });

  it("another company's admin can't approve, and is told the same as for a run that doesn't exist", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const runId = await startViaTool(admin);
    const [instance] = await workflow.get();
    await instance!.waitForStepResult({ name: "save draft" });
    const outsider = await newUser("approve-outsider");
    await refillWrites(outsider);
    const theirs = await callConfirmed("approve_report", { run_id: runId }, outsider);
    const nobody = await callConfirmed("approve_report", { run_id: "rpt-nope" }, outsider);
    expect(JSON.stringify(theirs.result!.content).replace(runId, "X")).toBe(JSON.stringify(nobody.result!.content).replace("rpt-nope", "X"));
    expect((await row(admin.orgId, runId))!.stage).toBe("awaiting_approval");
  });
});

// The run itself, with the approval delivered by the test (mockEvent), so
// the test can change roles between "approved" and "publish".
async function runWithApproval(starter: TestUser, approverId: string | null, before?: () => Promise<unknown>) {
  const runId = `rpt-${crypto.randomUUID()}`;
  const reportId = await withTestDb(async (db) =>
    (
      await db.query<{ report_id: number }>(
        "INSERT INTO reports (org_id, run_id, started_by, period_from, period_to) VALUES ($1, $2, $3, $4, $5) RETURNING report_id",
        [starter.orgId, runId, starter.userId, FROM, TO],
      )
    ).rows[0]!.report_id,
  );
  const instance = await introspectWorkflowInstance(env.SALES_REPORT, runId);
  await instance.modify(async (m) => {
    await m.disableRetryDelays();
    if (approverId) await m.mockEvent({ type: APPROVAL_EVENT, payload: { approverId, requestId: "test" } });
    else await m.forceEventTimeout({ name: "wait for approval" });
  });
  if (before) await before();
  const params: ReportParams = { tenant: { orgId: starter.orgId, userId: starter.userId, requestId: "test" }, reportId, from: FROM, to: TO };
  await env.SALES_REPORT.create({ id: runId, params });
  return { instance, runId };
}

describe("authority at run time", () => {
  it("an approver demoted between approving and publishing: nothing is published", async () => {
    const approver = await joinCompany(await newUser("approve-demoted"), admin.orgId, "admin");
    // The approval says "approved by an admin"; by the time the run reaches
    // publish, that person is a plain member.
    const { instance, runId } = await runWithApproval(admin, approver.userId, () => setRole(approver, "member"));
    await using _ = instance;
    // A refusal is an expected answer, not a crash: the run ends normally.
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toMatchObject({ stage: "refused" });
    const r = await row(admin.orgId, runId);
    expect(r).toMatchObject({ stage: "refused", approved_by: null });
    expect(r!.reason).toMatch(/no longer an admin/);
  });

  it("the person who asked for it removed before publishing: nothing is published", async () => {
    const starter = await joinCompany(await newUser("approve-starter"), admin.orgId, "member");
    const { instance, runId } = await runWithApproval(starter, admin.userId);
    await using _ = instance;
    await instance.waitForStepResult({ name: "save draft" });
    await removeMember(starter);
    // A refusal is an expected answer, not a crash: the run ends normally.
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toMatchObject({ stage: "refused" });
    const r = await row(admin.orgId, runId);
    expect(r).toMatchObject({ stage: "refused", approved_by: null });
    expect(r!.reason).toMatch(/no longer a member/);
  });

  it("an approver who is still an admin: published", async () => {
    const { instance, runId } = await runWithApproval(admin, admin.userId);
    await using _ = instance;
    await instance.waitForStatus("complete");
    expect(await row(admin.orgId, runId)).toMatchObject({ stage: "published", approved_by: admin.userId });
  });

  it("nobody approves in time: the report expires unpublished, its draft kept", async () => {
    const { instance, runId } = await runWithApproval(admin, null);
    await using _ = instance;
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toMatchObject({ stage: "expired" });
    const r = await row(admin.orgId, runId);
    expect(r).toMatchObject({ stage: "expired", approved_by: null });
    expect(r!.reason).toMatch(/^Expired: nobody approved it within 7 days/);
    expect(r!.summary).not.toBeNull();
  });
});
