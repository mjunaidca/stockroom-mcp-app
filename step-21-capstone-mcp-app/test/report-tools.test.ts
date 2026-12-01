// Step 13: the tools that drive the report Workflow, called through /mcp
// like Claude and ChatGPT call them. What must hold:
// - start_sales_report answers at once with a run ID, and get_report_status
//   shows the draft once the run has finished;
// - starting the same year twice hands back the open report, never a second run;
// - "year ending 2026-11" means December 2025 to November 2026;
// - members see only reports they started, admins see the company's, and
//   another company can't see a run at all (same words as "doesn't exist").
import { env } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { callTool, refillWrites } from "./helpers";
import { seedCompany, withTestDb } from "./sales-db";
import { joinCompany, newUser, type TestUser } from "./users";
import { reportPeriod } from "../src/sales/sales-report";

type Status = { run_id: string; stage: string; summary: { totals: { orders: number }; months: unknown[]; top_products: unknown[] } | null; started_by_you: boolean };

let admin: TestUser;

beforeEach(async () => {
  admin = await newUser("report-admin");
  await seedCompany(admin.orgId);
  await refillWrites(admin);
});

async function start(as: TestUser, args: Record<string, unknown> = { year_ending: "2026-11" }) {
  const reply = await callTool("start_sales_report", args, as);
  expect(reply.result?.isError, JSON.stringify(reply.result?.content)).toBeFalsy();
  return reply.result!.structuredContent as { run_id: string; period: { from: string; to: string }; already_running: boolean };
}

async function status(as: TestUser, runId?: string) {
  return callTool("get_report_status", runId ? { run_id: runId } : {}, as);
}

const reportCount = (orgId: string) =>
  withTestDb(async (db) => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM reports WHERE org_id = $1", [orgId])).rows[0]!.n);

describe("start_sales_report and get_report_status", () => {
  it("answers at once with a run ID, then shows the draft once the run finishes", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const started = await start(admin);
    expect(started).toMatchObject({ period: { from: "2025-12-01", to: "2026-11-30" }, already_running: false });
    expect(started.run_id).toMatch(/^rpt-/);

    // The row exists from the first second, before or while the run works.
    const early = (await status(admin, started.run_id)).result!.structuredContent as Status;
    expect(["collecting", "awaiting_approval"]).toContain(early.stage);

    const [instance] = await workflow.get();
    await instance!.waitForStepResult({ name: "save draft" });
    const done = await status(admin, started.run_id);
    const out = done.result!.structuredContent as Status;
    expect(out.stage).toBe("awaiting_approval");
    expect(out.started_by_you).toBe(true);
    expect(out.summary!.totals.orders).toBeGreaterThan(0);
    expect(out.summary!.months).toHaveLength(12);
    expect(out.summary!.top_products.length).toBeLessThanOrEqual(5); // small for the chat
    expect(JSON.stringify(done.result!.content)).toContain("waits for a company admin to approve it");

    // detail: full gives the report's whole lists (all 20), as saved.
    const full = (await callTool("get_report_status", { run_id: started.run_id, detail: "full" }, admin)).result!.structuredContent as Status & { summary: { top_customers: unknown[] } };
    const saved = await withTestDb(async (db) =>
      (await db.query<{ p: number; c: number }>("SELECT jsonb_array_length(summary->'top_products')::int AS p, jsonb_array_length(summary->'top_customers')::int AS c FROM reports WHERE run_id = $1", [started.run_id])).rows[0]!,
    );
    expect(saved.p).toBeGreaterThan(5);
    expect(full.summary!.top_products).toHaveLength(saved.p);
    expect(full.summary!.top_customers).toHaveLength(saved.c);

    // Leaving out run_id gives the latest one.
    expect(((await status(admin)).result!.structuredContent as Status).run_id).toBe(started.run_id);
  });

  it("starting the same year twice hands back the open report instead of a second run", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const first = await start(admin);
    const second = await start(admin);
    expect(second).toEqual({ ...first, already_running: true });
    // Two clicks at the same moment: still one open report.
    const [a, b] = await Promise.all([start(admin, { year_ending: "2025-11" }), start(admin, { year_ending: "2025-11" })]);
    expect(a.run_id).toBe(b.run_id);
    expect(await reportCount(admin.orgId)).toBe(2);
    expect(await workflow.get()).toHaveLength(2); // two runs, not four
  });

  it("year_ending means the 12 months ending with that month", () => {
    expect(reportPeriod("2026-11")).toEqual({ from: "2025-12-01", to: "2026-11-30" });
    expect(reportPeriod("2026-12")).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(reportPeriod("2024-02")).toEqual({ from: "2023-03-01", to: "2024-02-29" });
    expect(reportPeriod("2026-13")).toBeNull();
  });

  it("refuses a month that isn't one", async () => {
    const reply = await callTool("start_sales_report", { year_ending: "2026-13" }, admin);
    expect(reply.result!.isError).toBe(true);
    expect(await reportCount(admin.orgId)).toBe(0);
  });
});

describe("who can see a report", () => {
  it("a member sees their own; another member does not; an admin sees the company's", async () => {
    await using _workflow = await introspectWorkflow(env.SALES_REPORT);
    const asker = await joinCompany(await newUser("report-member"), admin.orgId, "member");
    const colleague = await joinCompany(await newUser("report-colleague"), admin.orgId, "member");
    await refillWrites(asker);
    const { run_id } = await start(asker);

    expect(((await status(asker, run_id)).result!.structuredContent as Status).started_by_you).toBe(true);

    const hidden = await status(colleague, run_id);
    expect(hidden.result!.isError).toBe(true);
    expect(JSON.stringify(hidden.result!.content)).toContain(`You have no report ${run_id} in this company`);

    const forAdmin = (await status(admin, run_id)).result!.structuredContent as Status;
    expect(forAdmin).toMatchObject({ run_id, started_by_you: false });
  });

  it("another company can't see the run, with the same words as a run that doesn't exist", async () => {
    await using _workflow = await introspectWorkflow(env.SALES_REPORT);
    const { run_id } = await start(admin);
    const outsider = await newUser("report-outsider");
    const theirs = await status(outsider, run_id);
    const nobody = await status(outsider, "rpt-does-not-exist");
    expect(theirs.result!.isError).toBe(true);
    expect(JSON.stringify(theirs.result!.content).replace(run_id, "X")).toBe(JSON.stringify(nobody.result!.content).replace("rpt-does-not-exist", "X"));
  });
});
