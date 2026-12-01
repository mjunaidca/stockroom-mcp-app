// Step 15, prompt 5: from an event to an action. The example flow:
//
//   1. Ayesha records an order that takes November past Alpha's target.
//   2. Two events: order.created and sales.threshold_reached.
//   3. A client (or the model reading list_recent_events) follows each
//      event's suggested next call:
//        order.created           -> list_orders  (the OrdersTable widget)
//        sales.threshold_reached -> start_sales_report (a Workflow run; a
//                                   task where the client speaks Tasks)
//
// What must hold: the suggested call works exactly as suggested, with no
// editing, and still goes through the tool's own permission checks.
import { env } from "cloudflare:workers";
import { introspectWorkflow } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callConfirmed, callTool, refillWrites, type ToolResult } from "./helpers";
import { seedCompany } from "./sales-db";
import { joinCompany, newUser, type TestUser } from "./users";
import { captureQueue, eventsOf, ORDER, setTarget } from "./event-helpers";
import { nextAction, type EventName } from "../src/sales/events";
import type { EventData } from "../src/sales/events";

let admin: TestUser;
beforeEach(async () => {
  admin = await newUser("flow-admin");
  await seedCompany(admin.orgId);
  await refillWrites(admin);
  await setTarget(admin.orgId, 1);
  captureQueue();
});
afterEach(() => vi.restoreAllMocks());

const actionsFor = async (orgId: string) => (await eventsOf(orgId)).map((e) => nextAction({ name: e.name as EventName, data: e.data as unknown as EventData }));

describe("an event leads to a widget and a report task", () => {
  it("order.created -> list_orders shows the new order (the OrdersTable widget)", async () => {
    const order = ((await callTool("create_order", ORDER, admin)).result as ToolResult).structuredContent as { order_number: string };
    const [show] = await actionsFor(admin.orgId);
    expect(show).toMatchObject({ tool: "list_orders", arguments: { customer: "Al-Noor Mart", from: "2026-11-20", to: "2026-11-20" } });
    const listed = (await callTool(show!.tool, show!.arguments, admin)).result as ToolResult;
    expect(listed.isError).toBeUndefined();
    expect(JSON.stringify(listed.structuredContent)).toContain(order.order_number);
  });

  it("sales.threshold_reached -> start_sales_report for the year ending that month starts a real run", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    await callTool("create_order", ORDER, admin);
    const report = (await actionsFor(admin.orgId)).find((a) => a.tool === "start_sales_report")!;
    expect(report.arguments).toEqual({ year_ending: "2026-11" });
    const started = (await callTool(report.tool, report.arguments, admin)).result as ToolResult;
    expect(started.isError).toBeUndefined();
    expect(started.structuredContent).toMatchObject({ run_id: expect.stringMatching(/^rpt-/) });
    const [instance] = await workflow.get();
    // The run builds the draft and then waits for an admin.
    await instance!.waitForStepResult({ name: "save draft" });
  });

  it("the suggestion authorizes nothing: a member following it can start a report, but publishing still needs an admin", async () => {
    await using workflow = await introspectWorkflow(env.SALES_REPORT);
    const member = await joinCompany(await newUser("flow-member"), admin.orgId, "member");
    await refillWrites(member);
    await callTool("create_order", ORDER, admin);
    const report = (await actionsFor(admin.orgId)).find((a) => a.tool === "start_sales_report")!;
    const started = (await callTool(report.tool, report.arguments, member)).result as ToolResult;
    expect(started.isError).toBeUndefined();
    // approve_report is the admin's door, event or no event.
    const approve = (await callConfirmed("approve_report", { run_id: (started.structuredContent as { run_id: string }).run_id }, member)).result as ToolResult;
    expect(approve.isError).toBe(true);
    const [instance] = await workflow.get();
    await instance!.waitForStepResult({ name: "save draft" });
  });
});
