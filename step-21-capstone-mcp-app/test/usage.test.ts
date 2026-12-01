// Step 20, prompt 4: the usage meter on every call, get_my_plan,
// upgrade_plan and the cost confirmation. Prompt 5's attack tests
// (test/billing-attacks.test.ts) add the races and the cross-company cases.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { callConfirmed, callTool, modernRpc } from "./helpers";
import { seedCompany } from "./sales-db";
import { joinCompany, newUser, type TestUser } from "./users";
import { companyUsage, unitsFor } from "../src/platform/billing/usage";
import { PLANS } from "../src/platform/plans";
import { buyPlan, fakeStripe } from "./billing-helpers";
import { sessionCookie } from "./users";

// Uses up a company's units so the next call meets the limit, without
// making 200 real calls (the meter itself is what we test, not the tools).
async function useUnits(user: TestUser, units: number) {
  const charged = await companyUsage(user).charge(user.orgId, units, false);
  expect(charged.ok).toBe(true);
}

let free: TestUser;

beforeAll(async () => {
  free = await newUser("meter-free", { plan: "free" });
  await seedCompany(free.orgId);
});
afterEach(() => vi.restoreAllMocks());

describe("what a call costs", () => {
  it("prices tools in units: most 1, the dashboard 1, searches 2, a report 20, imports by size, plan and status reads free", () => {
    expect(unitsFor("list_orders", {})).toBe(1);
    expect(unitsFor("show_sales_dashboard", { panels: [1, 2, 3, 4, 5, 6] })).toBe(1);
    expect(unitsFor("search_sales_policy", {})).toBe(2);
    expect(unitsFor("start_sales_report", {})).toBe(20);
    expect(unitsFor("bulk_import_orders", { csv: "header\n" + "row\n".repeat(120) })).toBe(3);
    expect(unitsFor("bulk_import_orders", { csv: "header\nrow" })).toBe(1);
    for (const freeTool of ["get_my_plan", "upgrade_plan", "get_report_status", "get_import_status", "get_dashboard_panel"]) expect(unitsFor(freeTool, {})).toBe(0);
  });
});

describe("the meter on every call", () => {
  it("counts a successful call, and gives the units back when the call fails", async () => {
    const user = await newUser("meter-count", { plan: "free" });
    await seedCompany(user.orgId);
    const before = await companyUsage(user).usage(user.orgId);
    expect((await callTool("list_orders", {}, user)).result?.isError).toBeFalsy();
    expect((await companyUsage(user).usage(user.orgId)).used).toBe(before.used + 1);
    // A tool error (an order for a customer the company doesn't have) costs nothing.
    const failed = await callTool("create_order", { customer_email: "nobody@nowhere.example", order_date: "2026-11-20", items: [{ sku: "OIL-CAN-5", quantity: 1 }] }, user);
    expect(failed.result?.isError).toBe(true);
    expect((await companyUsage(user).usage(user.orgId)).used).toBe(before.used + 1);
    // get_my_plan is free.
    await callTool("get_my_plan", {}, user);
    expect((await companyUsage(user).usage(user.orgId)).used).toBe(before.used + 1);
  });

  it("refuses with a clear, recoverable message and an upgrade link for an admin when the month is used up", async () => {
    const user = await newUser("meter-full", { plan: "free" });
    await useUnits(user, PLANS.free.unitsPerMonth);
    const reply = await callTool("list_orders", {}, user);
    expect(reply.result?.isError).toBe(true);
    const text = reply.result!.content[0]!.text;
    expect(text).toMatch(/^Usage limit reached\. Nothing was done\./);
    expect(text).toContain("200 of the 200 units");
    expect(text).toContain(`/billing?company=${encodeURIComponent(user.orgId)}&plan=pro`);
    expect(text).toContain("outside the chat");
  });

  it("tells a plain member to ask an admin", async () => {
    const owner = await newUser("meter-owner", { plan: "free" });
    const member = await joinCompany(await newUser("meter-member", { plan: "free" }), owner.orgId, "member");
    await useUnits(owner, PLANS.free.unitsPerMonth);
    const text = (await callTool("list_orders", {}, member)).result!.content[0]!.text;
    expect(text).toContain("Only an admin of this company can upgrade it");
  });

  it("asks an admin to open the billing page (URL-mode elicitation) when the client can open links, once", async () => {
    const user = await newUser("meter-url", { plan: "free" });
    await useUnits(user, PLANS.free.unitsPerMonth);
    const caps = { elicitation: { form: {}, url: {} } };
    const first = await modernRpc<Record<string, unknown>>("tools/call", { name: "list_orders", arguments: {} }, user, caps);
    expect(first.result?.resultType).toBe("input_required");
    const request = (first.result!.inputRequests as Record<string, { method: string; params: { mode: string; url: string } }>).upgrade!;
    expect(request.method).toBe("elicitation/create");
    expect(request.params.mode).toBe("url");
    expect(request.params.url).toContain("/billing?company=");
    // The client calls again after the person saw the link; the plan hasn't
    // changed, so the answer is the plain message, not the question again.
    const again = await modernRpc<{ isError?: boolean; content: { text: string }[] }>(
      "tools/call",
      { name: "list_orders", arguments: {}, inputResponses: { upgrade: { action: "accept" } } },
      user,
      caps,
    );
    expect(again.result?.isError).toBe(true);
    expect(again.result?.content[0]?.text).toMatch(/^Usage limit reached/);
  });

  it("lets the call through on the next try once Stripe's webhook has moved the company to Pro", async () => {
    const user = await newUser("meter-upgrade", { plan: "free" });
    await seedCompany(user.orgId);
    await useUnits(user, PLANS.free.unitsPerMonth);
    expect((await callTool("list_orders", {}, user)).result?.isError).toBe(true);
    await buyPlan(await sessionCookie(user), user.orgId, "pro", fakeStripe());
    const after = await callTool("list_orders", {}, user);
    expect(after.result?.isError).toBeFalsy();
    expect((await callTool("get_my_plan", {}, user)).result?.structuredContent).toMatchObject({ plan: "pro", units_limit: PLANS.pro.unitsPerMonth });
  });
});

describe("get_my_plan and upgrade_plan", () => {
  it("shows the plan, this month's use and when it starts again, with the billing page for an admin", async () => {
    const reply = await callTool("get_my_plan", {}, free);
    const view = reply.result!.structuredContent!;
    expect(view).toMatchObject({ plan: "free", plan_name: "Free", units_limit: 200, reports_limit: 1, can_manage: true });
    expect(view.billing_url).toContain("/billing?company=");
    expect(view.resets_on).toMatch(/^\d{4}-\d{2}-01$/);
  });

  it("upgrade_plan gives the link as text to a client that can't open one, and refuses a member", async () => {
    const reply = await callTool("upgrade_plan", { plan: "team" }, free);
    expect(reply.result?.isError).toBeFalsy();
    expect(reply.result!.structuredContent).toMatchObject({ plan: "team", opened: null });
    expect(reply.result!.content[0]!.text).toContain("plan=team");
    const member = await joinCompany(await newUser("upgrade-member", { plan: "free" }), free.orgId, "member");
    expect((await callTool("upgrade_plan", {}, member)).result?.isError).toBe(true);
  });

  it("upgrade_plan is a URL-mode elicitation where the client can open links", async () => {
    const first = await modernRpc<Record<string, unknown>>("tools/call", { name: "upgrade_plan", arguments: { plan: "pro" } }, free, { elicitation: { url: {} } });
    expect(first.result?.resultType).toBe("input_required");
  });
});

describe("a call that takes a big share of the month asks first", () => {
  it("on Free, a year-end report (20 of 200 units) asks, and costs nothing until the user agrees", async () => {
    const user = await newUser("meter-report", { plan: "free" });
    await seedCompany(user.orgId);
    const first = await callTool("start_sales_report", {}, user);
    const text = first.result!.content[0]!.text;
    expect(text).toContain("uses 20 of the 200 units your Free plan includes this month (10%)");
    expect((await companyUsage(user).usage(user.orgId)).used).toBe(0);
    const confirmed = await callConfirmed("start_sales_report", {}, user);
    expect(confirmed.result?.isError).toBeFalsy();
    expect(await companyUsage(user).usage(user.orgId)).toMatchObject({ used: 20, reports: 1 });
    // Free includes one report a month: the second is refused at the meter.
    const second = await callTool("start_sales_report", { year_ending: "2025-11" }, user);
    expect(second.result!.content[0]!.text).toContain("used all 1 year-end report its Free plan includes");
  });

  it("on Enterprise the same report doesn't ask", async () => {
    const big = await newUser("meter-big");
    await seedCompany(big.orgId);
    const reply = await callTool("start_sales_report", {}, big);
    expect(reply.result!.content[0]!.text).toMatch(/^Report started/);
  });
});
