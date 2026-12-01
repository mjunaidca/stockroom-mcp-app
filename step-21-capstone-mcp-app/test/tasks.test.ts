// Step 14: the sales report as an MCP task. What must hold:
// - the server announces the Tasks extension in server/discover;
// - a client that declares Tasks on the request gets a ticket (resultType
//   "task") whose ID is the Workflow run; one that doesn't gets step 13's
//   run_id, unchanged (ChatGPT, Claude Desktop);
// - tasks/get follows the report: working while it is built and while it
//   waits for approval, completed with the report once published,
//   completed with isError when it is refused;
// - the draft asks an admin "Publish this report?" (input_required, an
//   elicitation form); yes through tasks/update publishes it, no cancels it;
//   a member is never asked and a member's answer is ignored;
// - tasks/cancel marks the report cancelled and terminates the Workflow run;
// - authority at run time: an admin's late "yes" for a report whose starter
//   was removed while it waited cancels it with the reason instead; a
//   demoted admin's answer is ignored;
// - tasks/get refuses a client that didn't declare Tasks (-32021), and gives
//   the same "not found" for a made-up ticket, another company's ticket and
//   a colleague's ticket the caller may not see; a colleague who is an admin
//   may follow it.
import { env } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callConfirmed, callTool, modernRpc, refillWrites, type ToolResult } from "./helpers";
import { seedCompany, withTestDb } from "./sales-db";
import { joinCompany, newUser, type TestUser } from "./users";
import { TASKS_EXTENSION, type DetailedTask } from "../src/sales/tasks";

const TASKS = { extensions: { [TASKS_EXTENSION]: {} } };

let admin: TestUser;
beforeEach(async () => {
  admin = await newUser("task-admin");
  await seedCompany(admin.orgId);
  await refillWrites(admin);
});

const startAsTask = (as: TestUser) =>
  modernRpc<DetailedTask & { resultType: string }>("tools/call", { name: "start_sales_report", arguments: { year_ending: "2026-11" } }, as, TASKS);
const getTask = (taskId: string, as: TestUser, caps: Record<string, unknown> = TASKS) => modernRpc<DetailedTask & { resultType: string }>("tasks/get", { taskId }, as, caps);

describe("announcing Tasks", () => {
  it("server/discover lists the Tasks extension", async () => {
    const reply = await modernRpc<{ capabilities: { extensions?: Record<string, unknown> } }>("server/discover", {}, admin);
    expect(reply.result!.capabilities.extensions).toHaveProperty(TASKS_EXTENSION);
  });
});

describe("start_sales_report, two doors", () => {
  it("a client that declares Tasks gets a ticket at once: the run ID, working, with poll and TTL hints", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const reply = await startAsTask(admin);
    const ticket = reply.result!;
    expect(ticket).toMatchObject({ resultType: "task", status: "working", pollIntervalMs: 5000 });
    expect(ticket.taskId).toMatch(/^rpt-[0-9a-f-]{36}$/);
    expect(ticket.ttlMs).toBeGreaterThan(7 * 24 * 60 * 60 * 1000);
    // The ticket names a real run.
    expect(await workflow.get()).toHaveLength(1);
    // And tasks/get finds it straight away (spec: durably created first).
    expect((await getTask(ticket.taskId, admin)).result).toMatchObject({ resultType: "complete", taskId: ticket.taskId });
  });

  it("a client that doesn't declare Tasks gets step 13's run_id, not a ticket", async () => {
    await using _workflow = await introspectWorkflow(env.SALES_REPORT);
    const plain = await modernRpc<ToolResult & { resultType: string }>("tools/call", { name: "start_sales_report", arguments: { year_ending: "2026-11" } }, admin);
    expect(plain.result!.resultType).toBe("complete");
    expect(plain.result!.structuredContent).toMatchObject({ already_running: false });
    expect((plain.result!.structuredContent as { run_id: string }).run_id).toMatch(/^rpt-/);
    // The older protocol revision (no capabilities at all): the same.
    const legacy = await callTool("start_sales_report", { year_ending: "2026-11" }, admin);
    expect(legacy.result!.structuredContent).toMatchObject({ already_running: true });
  });
});

describe("tasks/get follows the report", () => {
  it("working while built and while waiting for approval, completed with the full report once published", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const taskId = (await startAsTask(admin)).result!.taskId;
    const [instance] = await workflow.get();

    await instance!.waitForStepResult({ name: "save draft" });
    // The step 13 tool still approves a report that is also a task.
    await callConfirmed("approve_report", { run_id: taskId }, admin);
    await instance!.waitForStatus("complete");
    const done = (await getTask(taskId, admin)).result!;
    expect(done).toMatchObject({ status: "completed", resultType: "complete" });
    const result = done.result as unknown as ToolResult;
    expect(result.isError).toBeUndefined();
    const report = (result.structuredContent as { report: { stage: string; summary: { top_products: unknown[] } } }).report;
    expect(report.stage).toBe("published");
    expect(report.summary.top_products.length).toBeGreaterThan(5); // the full report, not the chat-sized top 5
  });

  it("a refused report completes with isError (the spec keeps 'failed' for protocol errors)", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const member = await joinCompany(await newUser("task-starter"), admin.orgId, "member");
    await refillWrites(member);
    // The publish step's refusal is retried like any step error; skip the
    // 10 s waits between tries.
    await workflow.modifyAll(async (m) => m.disableRetryDelays());
    const taskId = (await startAsTask(member)).result!.taskId;
    const [instance] = await workflow.get();
    await instance!.waitForStepResult({ name: "save draft" });
    // The starter leaves the company; the admin approves; the publish step's
    // re-check refuses.
    await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?`).bind(member.userId, admin.orgId).run();
    await callConfirmed("approve_report", { run_id: taskId }, admin);
    // Poll like a client would, until the ticket is done. The starter can't
    // ask any more (removed); the admin can.
    const done = await vi.waitFor(
      async () => {
        const t = (await getTask(taskId, admin)).result!;
        if (t.status !== "completed") throw new Error(`still ${t.status}`);
        return t;
      },
      { timeout: 10_000, interval: 100 },
    );
    expect((done.result as unknown as ToolResult).isError).toBe(true);
  });
});

describe("tasks/get refuses what it must", () => {
  it("a client that didn't declare Tasks gets -32021 Missing required client capability", async () => {
    await using _workflow = await introspectWorkflow(env.SALES_REPORT);
    const taskId = (await startAsTask(admin)).result!.taskId;
    const reply = await getTask(taskId, admin, {});
    expect(reply.error?.code).toBe(-32021);
  });

  it("a made-up ticket, another company's ticket and a colleague's all get the same 'not found'; an admin colleague may follow it", async () => {
    await using _workflow = await introspectWorkflow(env.SALES_REPORT);
    const member = await joinCompany(await newUser("task-owner"), admin.orgId, "member");
    await refillWrites(member);
    const taskId = (await startAsTask(member)).result!.taskId;

    const made = await getTask("rpt-00000000-0000-0000-0000-000000000000", admin);
    const stranger = await newUser("task-stranger"); // another company
    const other = await getTask(taskId, stranger);
    const colleague = await joinCompany(await newUser("task-colleague"), admin.orgId, "member");
    const peer = await getTask(taskId, colleague);
    for (const reply of [made, other, peer]) {
      expect(reply.error).toEqual({ code: -32602, message: "Failed to retrieve task: Task not found" });
    }
    // The company's admin approves reports, so may follow them.
    expect(["working", "input_required"]).toContain((await getTask(taskId, admin)).result!.status);
  });
});

// ---- Prompt 4: the question, the answer, cancelling --------------------------

const update = (taskId: string, answer: unknown, as: TestUser) =>
  modernRpc("tasks/update", { taskId, inputResponses: { publish: answer } }, as, TASKS);
const cancel = (taskId: string, as: TestUser) => modernRpc("tasks/cancel", { taskId }, as, TASKS);
const YES = { action: "accept", content: { publish: true } };
const stageOf = async (orgId: string, runId: string) =>
  withTestDb(async (db) => (await db.query<{ stage: string; reason: string | null; approved_by: string | null }>("SELECT stage, reason, approved_by FROM reports WHERE org_id = $1 AND run_id = $2", [orgId, runId])).rows[0]!);
const pollUntil = (taskId: string, as: TestUser, status: string) =>
  vi.waitFor(
    async () => {
      const t = (await getTask(taskId, as)).result!;
      if (t.status !== status) throw new Error(`still ${t.status}`);
      return t;
    },
    { timeout: 10_000, interval: 100 },
  );

describe("input_required: the draft asks an admin to publish it", () => {
  it("an admin is asked with an elicitation form showing the totals; yes publishes it, approved by that admin", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const taskId = (await startAsTask(admin)).result!.taskId;
    const [instance] = await workflow.get();
    await instance!.waitForStepResult({ name: "save draft" });

    const asked = (await getTask(taskId, admin)).result!;
    expect(asked.status).toBe("input_required");
    const question = asked.inputRequests!.publish!;
    expect(question.method).toBe("elicitation/create");
    expect(question.params).toMatchObject({ mode: "form", requestedSchema: { required: ["publish"] } });
    expect(question.params.message).toMatch(/orders, revenue \d+ PKR/);

    expect((await update(taskId, YES, admin)).result).toMatchObject({ resultType: "complete" });
    const done = await pollUntil(taskId, admin, "completed");
    expect((done.result as unknown as ToolResult).isError).toBeUndefined();
    expect(await stageOf(admin.orgId, taskId)).toMatchObject({ stage: "published", approved_by: admin.userId });
  });

  it("no cancels the report and stops its run", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const taskId = (await startAsTask(admin)).result!.taskId;
    const [instance] = await workflow.get();
    await instance!.waitForStepResult({ name: "save draft" });
    await update(taskId, { action: "decline" }, admin);
    const t = (await getTask(taskId, admin)).result!;
    expect(t.status).toBe("cancelled");
    expect(t.statusMessage).toMatch(/chose not to publish/);
    await instance!.waitForStatus("terminated");
  });

  it("closing the form without answering means 'not now': no longer asked, still waiting, and approve_report can still publish it", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const taskId = (await startAsTask(admin)).result!.taskId;
    const [instance] = await workflow.get();
    await instance!.waitForStepResult({ name: "save draft" });
    await update(taskId, { action: "cancel" }, admin);
    const t = (await getTask(taskId, admin)).result!;
    expect(t.status).toBe("working");
    expect(t.inputRequests).toBeUndefined();
    expect((await stageOf(admin.orgId, taskId)).stage).toBe("awaiting_approval");
    await callConfirmed("approve_report", { run_id: taskId }, admin);
    await pollUntil(taskId, admin, "completed");
    expect((await stageOf(admin.orgId, taskId)).stage).toBe("published");
  });

  it("a member who started a report is not asked, and a member's answer is ignored", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const member = await joinCompany(await newUser("task-member"), admin.orgId, "member");
    await refillWrites(member);
    const taskId = (await startAsTask(member)).result!.taskId;
    const [instance] = await workflow.get();
    await instance!.waitForStepResult({ name: "save draft" });
    const t = (await getTask(taskId, member)).result!;
    expect(t.status).toBe("working");
    expect(t.inputRequests).toBeUndefined();
    await update(taskId, YES, member);
    // The company's admin is asked about the same report. Had the member's
    // yes reached the run, it would have woken and refused (not an admin);
    // instead it still waits, and the admin's yes publishes it.
    expect((await getTask(taskId, admin)).result!.status).toBe("input_required");
    await workflow.modifyAll(async (m) => m.disableRetryDelays());
    await update(taskId, YES, admin);
    await pollUntil(taskId, admin, "completed");
    expect(await stageOf(admin.orgId, taskId)).toMatchObject({ stage: "published", approved_by: admin.userId });
  });
});

describe("tasks/cancel", () => {
  it("cancelling marks the report cancelled and terminates its Workflow run", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const taskId = (await startAsTask(admin)).result!.taskId;
    const [instance] = await workflow.get();
    await instance!.waitForStepResult({ name: "save draft" });
    expect((await cancel(taskId, admin)).result).toMatchObject({ resultType: "complete" });
    await instance!.waitForStatus("terminated");
    expect(await stageOf(admin.orgId, taskId)).toMatchObject({ stage: "cancelled" });
    expect((await getTask(taskId, admin)).result).toMatchObject({ status: "cancelled", statusMessage: expect.stringMatching(/person who asked for it/) });
    // A finished task: cancel again is simply acknowledged; nothing changes.
    expect((await cancel(taskId, admin)).result).toMatchObject({ resultType: "complete" });
  });

  it("tenant isolation: another company's tasks/cancel and tasks/update get 'not found' and change nothing", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const taskId = (await startAsTask(admin)).result!.taskId;
    const [instance] = await workflow.get();
    await instance!.waitForStepResult({ name: "save draft" });
    const stranger = await newUser("task-intruder"); // an admin of ANOTHER company
    for (const reply of [await cancel(taskId, stranger), await update(taskId, YES, stranger)]) {
      expect(reply.error).toEqual({ code: -32602, message: "Failed to retrieve task: Task not found" });
    }
    expect((await stageOf(admin.orgId, taskId)).stage).toBe("awaiting_approval");
  });
});

describe("authority at run time", () => {
  it("the starter removed while the task waits in input_required: a late yes cancels it with the reason, nothing is published", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const starter = await joinCompany(await newUser("task-leaver"), admin.orgId, "admin");
    await refillWrites(starter);
    const taskId = (await startAsTask(starter)).result!.taskId;
    const [instance] = await workflow.get();
    await instance!.waitForStepResult({ name: "save draft" });
    expect((await getTask(taskId, starter)).result!.status).toBe("input_required");

    await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?`).bind(starter.userId, admin.orgId).run();
    // Another admin answers yes days later.
    await update(taskId, YES, admin);
    const t = (await getTask(taskId, admin)).result!;
    expect(t.status).toBe("cancelled");
    expect(t.statusMessage).toMatch(/no longer a member/);
    await instance!.waitForStatus("terminated");
    expect((await stageOf(admin.orgId, taskId)).approved_by).toBeNull();
  });

  it("an admin who started a report and was demoted before answering: the answer is ignored, the report keeps waiting", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const starter = await joinCompany(await newUser("task-demoted"), admin.orgId, "admin");
    await refillWrites(starter);
    const taskId = (await startAsTask(starter)).result!.taskId;
    const [instance] = await workflow.get();
    await instance!.waitForStepResult({ name: "save draft" });
    await env.DB.prepare(`UPDATE "member" SET "role" = 'member' WHERE "userId" = ? AND "organizationId" = ?`).bind(starter.userId, admin.orgId).run();
    // Still the starter, so they can see the task, but no longer asked.
    expect((await getTask(taskId, starter)).result!.status).toBe("working");
    await update(taskId, YES, starter);
    // Had that yes reached the run, it would have woken with a demoted
    // approver and refused. It is still waiting, so a real admin's yes
    // publishes it.
    await workflow.modifyAll(async (m) => m.disableRetryDelays());
    await update(taskId, YES, admin);
    await pollUntil(taskId, admin, "completed");
    expect(await stageOf(admin.orgId, taskId)).toMatchObject({ stage: "published", approved_by: admin.userId });
  });
});
