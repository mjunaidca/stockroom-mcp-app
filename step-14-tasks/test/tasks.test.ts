// Step 14: the sales report as an MCP task. What must hold:
// - the server announces the Tasks extension in server/discover;
// - a client that declares Tasks on the request gets a ticket (resultType
//   "task") whose ID is the Workflow run; one that doesn't gets step 13's
//   run_id, unchanged (ChatGPT, Claude Desktop);
// - tasks/get follows the report: working while it is built and while it
//   waits for approval, completed with the report once published,
//   completed with isError when it is refused;
// - tasks/get refuses a client that didn't declare Tasks (-32021), and gives
//   the same "not found" for a made-up ticket, another company's ticket and
//   a colleague's ticket the caller may not see; a colleague who is an admin
//   may follow it.
import { env } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callTool, modernRpc, refillWrites, type ToolResult } from "./helpers";
import { seedCompany } from "./sales-db";
import { joinCompany, newUser, type TestUser } from "./users";
import { TASKS_EXTENSION, type DetailedTask } from "../src/tasks";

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
    const waiting = (await getTask(taskId, admin)).result!;
    expect(waiting).toMatchObject({ status: "working" });
    expect(waiting.statusMessage).toContain("approve");

    await callTool("approve_report", { run_id: taskId }, admin);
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
    await callTool("approve_report", { run_id: taskId }, admin);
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
    expect((await getTask(taskId, admin)).result).toMatchObject({ taskId, status: "working" });
  });
});
