// Step 20, prompt 5: the billing attack tests. Each one is a way someone
// (or bad luck) could get a plan they didn't pay for, or keep using one
// they stopped paying for. All must pass before step 20 is done.
//
//   1. the wrong person:   a plain member tries to upgrade the company
//   2. the wrong company:  a webhook for A's checkout, its metadata naming B
//   3. repeated events:    the same event delivered twice
//   4. late events:        an older event arriving after a newer one
//   5. races:              twenty calls at once against the last units
//   6. cancellations:      a queued import and a waiting report stop when
//                          the company is no longer within its plan
import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callTool, refillWrites } from "./helpers";
import { seedCompany, withTestDb } from "./sales-db";
import { joinCompany, newUser, sessionCookie, type TestUser } from "./users";
import {
  newSubscriptionId,
  billingRow,
  buyPlan,
  completedSession,
  eventsFor,
  fakeStripe,
  pagePost,
  sendWebhook,
  stripeEvent,
  subscription,
} from "./billing-helpers";
import { companyUsage } from "../src/platform/billing/usage";
import { PLANS } from "../src/platform/plans";
import { consumeImports } from "../src/sales/import-consumer";
import type { ImportMessage } from "../src/sales/imports";
import { APPROVAL_EVENT, type ReportParams } from "../src/sales/sales-report";

afterEach(() => vi.restoreAllMocks());

const outcomeOf = async (res: Response) => ((await res.json()) as { outcome: string }).outcome;

// A paying company on Pro, bought through the real path.
async function proCompany(name: string) {
  const admin = await newUser(name, { plan: "free" });
  const cookie = await sessionCookie(admin);
  const bought = await buyPlan(cookie, admin.orgId, "pro", fakeStripe());
  expect((await billingRow(admin.orgId))!.plan).toBe("pro");
  return { admin, cookie, ...bought };
}

describe("1. the wrong person", () => {
  it("a member who isn't an admin can't start a checkout, open the portal or get the upgrade link", async () => {
    const owner = await newUser("atk-owner", { plan: "free" });
    const member = await joinCompany(await newUser("atk-member", { plan: "free" }), owner.orgId, "member");
    const fake = fakeStripe();
    const cookie = await sessionCookie(member);
    expect((await pagePost("/api/billing/checkout", cookie, { company: owner.orgId, plan: "team" })).status).toBe(403);
    expect((await pagePost("/api/billing/portal", cookie, { company: owner.orgId })).status).toBe(403);
    expect((await callTool("upgrade_plan", { plan: "team" }, member)).result?.isError).toBe(true);
    expect(fake.checkouts).toHaveLength(0);
    expect((await billingRow(owner.orgId))?.plan ?? "free").toBe("free");
  });

  it("nobody can start a checkout for a company they don't belong to", async () => {
    const victim = await newUser("atk-victim", { plan: "free" });
    const outsider = await newUser("atk-outsider", { plan: "free" });
    const fake = fakeStripe();
    const res = await pagePost("/api/billing/checkout", await sessionCookie(outsider), { company: victim.orgId, plan: "pro" });
    expect(res.status).toBe(403);
    expect(fake.checkouts).toHaveLength(0);
  });
});

describe("2. the wrong company", () => {
  it("a completed checkout recorded against A can't change B's plan, even when its metadata names B", async () => {
    const a = await newUser("atk-a", { plan: "free" });
    const b = await newUser("atk-b", { plan: "free" });
    const fake = fakeStripe();
    await pagePost("/api/billing/checkout", await sessionCookie(a), { company: a.orgId, plan: "team" });
    const { id: sessionId, params } = fake.checkouts.at(-1)!;
    fake.subscriptions.set("sub_testattack1", subscription({ id: "sub_testattack1", customer: "cus_testattack1", status: "active", price: env.STRIPE_PRICE_TEAM }));
    const res = await sendWebhook(
      stripeEvent(
        "checkout.session.completed",
        completedSession({
          sessionId,
          reference: params.get("client_reference_id"),
          customer: "cus_testattack1",
          subscription: "sub_testattack1",
          // Everything a sender could choose points at B.
          metadata: { org_id: b.orgId, company: b.orgId },
        }),
      ),
    );
    expect(res.status).toBe(200);
    expect((await billingRow(a.orgId))!.plan).toBe("team");
    expect(await billingRow(b.orgId)).toBeUndefined();
  });

  it("a forged client_reference_id (B's record) on A's session changes nobody's plan", async () => {
    const a = await newUser("atk-ref-a", { plan: "free" });
    const b = await newUser("atk-ref-b", { plan: "free" });
    const fake = fakeStripe();
    await pagePost("/api/billing/checkout", await sessionCookie(a), { company: a.orgId, plan: "pro" });
    const sessionA = fake.checkouts.at(-1)!.id;
    await pagePost("/api/billing/checkout", await sessionCookie(b), { company: b.orgId, plan: "pro" });
    const referenceB = fake.checkouts.at(-1)!.params.get("client_reference_id");
    const res = await sendWebhook(stripeEvent("checkout.session.completed", completedSession({ sessionId: sessionA, reference: referenceB, customer: "cus_testattack2", subscription: "sub_testattack2" })));
    expect(await outcomeOf(res)).toBe("reference_mismatch");
    // Both companies have a Stripe customer row now (made when their
    // checkout started), and both are still on Free.
    expect((await billingRow(a.orgId))!.plan).toBe("free");
    expect((await billingRow(b.orgId))!.plan).toBe("free");
  });

  it("a subscription event for A's Stripe customer only ever touches A", async () => {
    const a = await proCompany("atk-sub-a");
    const b = await newUser("atk-sub-b", { plan: "free" });
    await sendWebhook(
      stripeEvent("customer.subscription.updated", { ...subscription({ id: a.subscription, customer: a.customer, status: "active", price: env.STRIPE_PRICE_TEAM }), metadata: { stockroom_deployment: new URL(env.BETTER_AUTH_URL).host, org_id: b.orgId } }, { created: Math.floor(Date.now() / 1000) + 5 }),
    );
    expect((await billingRow(a.admin.orgId))!.plan).toBe("team");
    expect(await billingRow(b.orgId)).toBeUndefined();
  });

  it("one company's usage never counts against another's", async () => {
    const a = await newUser("atk-use-a", { plan: "free" });
    const b = await newUser("atk-use-b", { plan: "free" });
    await companyUsage(a).charge(a.orgId, PLANS.free.unitsPerMonth, false);
    expect((await callTool("get_my_plan", {}, a)).result!.structuredContent).toMatchObject({ units_used: 200 });
    expect((await callTool("get_my_plan", {}, b)).result!.structuredContent).toMatchObject({ units_used: 0 });
    await seedCompany(b.orgId);
    expect((await callTool("list_orders", {}, b)).result?.isError).toBeFalsy();
  });
});

describe("3. repeated events", () => {
  it("the same event delivered twice changes the plan once", async () => {
    const a = await proCompany("atk-dup");
    const event = stripeEvent("customer.subscription.deleted", subscription({ id: a.subscription, customer: a.customer, status: "canceled" }), { created: Math.floor(Date.now() / 1000) + 5 });
    expect(await outcomeOf(await sendWebhook(event))).toBe("applied");
    // Meanwhile the company buys again (a new subscription, newer events)...
    await withTestDb((db) => db.query("UPDATE billing_accounts SET plan = 'team', status = 'active' WHERE org_id = $1", [a.admin.orgId]));
    // ...and Stripe delivers the old cancellation again: nothing changes.
    expect(await outcomeOf(await sendWebhook(event))).toBe("duplicate");
    expect((await billingRow(a.admin.orgId))!.plan).toBe("team");
    expect((await eventsFor(a.admin.orgId)).filter((e) => e.event_id === event.id)).toHaveLength(1);
  });

  it("two deliveries of one event at the same moment still apply it once", async () => {
    const a = await proCompany("atk-dup-race");
    const event = stripeEvent("customer.subscription.updated", subscription({ id: a.subscription, customer: a.customer, status: "active", price: env.STRIPE_PRICE_TEAM }), { created: Math.floor(Date.now() / 1000) + 5 });
    const outcomes = await Promise.all([sendWebhook(event), sendWebhook(event)].map(async (p) => outcomeOf(await p)));
    expect(outcomes.sort()).toEqual(["applied", "duplicate"]);
  });
});

describe("4. late events", () => {
  it("an older event arriving after a newer one doesn't undo it", async () => {
    const a = await proCompany("atk-late");
    const now = Math.floor(Date.now() / 1000);
    // Created at :10, the move to Team; created at :05, an older Pro update.
    const newer = stripeEvent("customer.subscription.updated", subscription({ id: a.subscription, customer: a.customer, status: "active", price: env.STRIPE_PRICE_TEAM }), { created: now + 10 });
    const older = stripeEvent("customer.subscription.updated", subscription({ id: a.subscription, customer: a.customer, status: "active", price: env.STRIPE_PRICE_PRO }), { created: now + 5 });
    expect(await outcomeOf(await sendWebhook(newer))).toBe("applied");
    expect(await outcomeOf(await sendWebhook(older))).toBe("stale");
    expect((await billingRow(a.admin.orgId))!.plan).toBe("team");
    expect((await eventsFor(a.admin.orgId)).find((e) => e.event_id === older.id)?.outcome).toBe("stale");
  });

  it("a cancellation that arrives late still can't undo a newer purchase", async () => {
    const a = await proCompany("atk-late-cancel");
    const now = Math.floor(Date.now() / 1000);
    await sendWebhook(stripeEvent("customer.subscription.updated", subscription({ id: a.subscription, customer: a.customer, status: "active", price: env.STRIPE_PRICE_TEAM }), { created: now + 20 }));
    await sendWebhook(stripeEvent("customer.subscription.deleted", subscription({ id: a.subscription, customer: a.customer, status: "canceled" }), { created: now + 10 }));
    expect((await billingRow(a.admin.orgId))!.plan).toBe("team");
  });
});

describe("5. races", () => {
  it("twenty calls at once can't go past the limit: the meter counts them one at a time", async () => {
    const user = await newUser("atk-race", { plan: "free" });
    await seedCompany(user.orgId);
    // 195 of 200 used: exactly 5 one-unit calls fit.
    await companyUsage(user).charge(user.orgId, PLANS.free.unitsPerMonth - 5, false);
    const replies = await Promise.all(Array.from({ length: 20 }, () => callTool("get_sales_summary", { group_by: "month" }, user)));
    const passed = replies.filter((r) => !r.result?.isError).length;
    const limited = replies.filter((r) => r.result?.content[0]?.text.startsWith("Usage limit reached")).length;
    expect(passed).toBe(5);
    expect(limited).toBe(15);
    expect((await companyUsage(user).usage(user.orgId)).used).toBe(PLANS.free.unitsPerMonth);
  });

  it("twenty meter charges at once, straight at the object: exactly the allowance passes", async () => {
    const user = await newUser("atk-race-raw", { plan: "free" });
    const results = await Promise.all(Array.from({ length: 20 }, () => companyUsage(user).charge(user.orgId, 20, false)));
    expect(results.filter((r) => r.ok)).toHaveLength(10);
    expect((await companyUsage(user).usage(user.orgId)).used).toBe(200);
  });
});

describe("6. cancellations stop queued work", () => {
  let sent: ImportMessage[] = [];
  beforeEach(() => {
    sent = [];
    vi.spyOn(env.ORDER_IMPORTS, "sendBatch").mockImplementation(async (messages) => {
      for (const m of messages) sent.push(m.body as ImportMessage);
      return { metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } } } as QueueSendBatchResponse;
    });
  });

  // A Pro company that has used 500 units this month: within Pro (3,000),
  // well over Free (200). Then Stripe says the subscription ended.
  async function cancelledAfterUse(name: string) {
    const pro = await proCompany(name);
    await seedCompany(pro.admin.orgId);
    await refillWrites(pro.admin);
    await companyUsage(pro.admin).charge(pro.admin.orgId, 500, false);
    const cancel = async () => {
      const res = await sendWebhook(stripeEvent("customer.subscription.deleted", subscription({ id: pro.subscription, customer: pro.customer, status: "canceled" }), { created: Math.floor(Date.now() / 1000) + 5 }));
      expect(await outcomeOf(res)).toBe("applied");
    };
    return { ...pro, cancel };
  }

  it("a queued import: the consumer finds the company over its new plan and writes nothing", async () => {
    const c = await cancelledAfterUse("atk-cancel-import");
    const csv = ["order_ref,order_date,customer_email,sku,quantity,unit_price", "INV-9001,2024-03-02,admin@gulberggrocery.pk,ATTA-10,1,2450"].join("\n");
    const started = await callTool("bulk_import_orders", { csv }, c.admin);
    expect(started.result?.isError).toBeFalsy();
    const importId = (started.result!.structuredContent as { import_id: number }).import_id;
    // Stripe's cancellation lands while the file waits in the queue.
    await c.cancel();
    const messages = sent.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack: () => {}, retry: () => {} }));
    await consumeImports({ queue: "stockroom-inventory-imports", messages, ackAll: () => {}, retryAll: () => {} } as unknown as MessageBatch<ImportMessage>);
    const outcome = await withTestDb(async (db) => (await db.query<{ outcome: string }>("SELECT outcome FROM import_outcomes WHERE org_id = $1 AND import_id = $2", [c.admin.orgId, importId])).rows);
    expect(outcome.map((o) => o.outcome)).toEqual(["refused"]);
    const reason = await withTestDb(async (db) => (await db.query<{ r: string }>("SELECT stopped_reason AS r FROM imports WHERE org_id = $1 AND import_id = $2", [c.admin.orgId, importId])).rows[0]!.r);
    expect(reason).toMatch(/now on the Free plan/);
    const saved = await withTestDb(async (db) => (await db.query("SELECT 1 FROM orders WHERE org_id = $1 AND source_ref = 'INV-9001'", [c.admin.orgId])).rows);
    expect(saved).toHaveLength(0);
  });

  it("a queued report: its next step finds the company over its new plan, and nothing is built or published", async () => {
    const c = await cancelledAfterUse("atk-cancel-report");
    const runId = `rpt-atk-${crypto.randomUUID().slice(0, 8)}`;
    const reportId = await withTestDb(async (db) =>
      (await db.query<{ report_id: number }>("INSERT INTO reports (org_id, run_id, started_by, period_from, period_to) VALUES ($1, $2, $3, '2025-12-01', '2026-11-30') RETURNING report_id", [c.admin.orgId, runId, c.admin.userId])).rows[0]!.report_id,
    );
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, runId);
    await instance.modify(async (m) => {
      await m.disableRetryDelays();
      await m.mockEvent({ type: APPROVAL_EVENT, payload: { approverId: c.admin.userId, requestId: "test" } });
    });
    // Stripe's cancellation lands while the report waits to run.
    await c.cancel();
    const params: ReportParams = { tenant: { orgId: c.admin.orgId, userId: c.admin.userId, requestId: "test" }, reportId, from: "2025-12-01", to: "2026-11-30" };
    await env.SALES_REPORT.create({ id: runId, params });
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toMatchObject({ stage: "refused" });
    const r = await withTestDb(async (db) => (await db.query<{ stage: string; reason: string }>("SELECT stage, reason FROM reports WHERE org_id = $1 AND run_id = $2", [c.admin.orgId, runId])).rows[0]);
    expect(r!.stage).toBe("refused");
    expect(r!.reason).toMatch(/now on the Free plan/);
  });
});

describe("7. two payments, stray subscriptions and contract plans (review of step 20)", () => {
  it("starting a second checkout expires the first, and both use the company's one Stripe customer", async () => {
    const admin = await newUser("atk-two-tabs", { plan: "free" });
    const cookie = await sessionCookie(admin);
    const fake = fakeStripe();
    await pagePost("/api/billing/checkout", cookie, { company: admin.orgId, plan: "pro" });
    await pagePost("/api/billing/checkout", cookie, { company: admin.orgId, plan: "team" });
    const [first, second] = fake.checkouts.slice(-2);
    expect(fake.expired).toContain(first!.id);
    expect(fake.expired).not.toContain(second!.id);
    expect(first!.params.get("customer")).toMatch(/^cus_/);
    expect(second!.params.get("customer")).toBe(first!.params.get("customer"));
  });

  it("a second paid subscription never replaces the first; it is ignored and logged for a refund", async () => {
    const a = await proCompany("atk-double-pay");
    // A second checkout that somehow got paid too (the last-second race).
    const fake = fakeStripe();
    await withTestDb((db) => db.query("UPDATE billing_accounts SET status = 'canceled', plan = 'free' WHERE org_id = $1", [a.admin.orgId]));
    await pagePost("/api/billing/checkout", a.cookie, { company: a.admin.orgId, plan: "team" });
    await withTestDb((db) => db.query("UPDATE billing_accounts SET status = 'active', plan = 'pro' WHERE org_id = $1", [a.admin.orgId]));
    const { id: sessionId, params } = fake.checkouts.at(-1)!;
    const sub2 = newSubscriptionId();
    fake.subscriptions.set(sub2, subscription({ id: sub2, customer: a.customer, status: "active", price: env.STRIPE_PRICE_TEAM }));
    const res = await sendWebhook(
      stripeEvent("checkout.session.completed", completedSession({ sessionId, reference: params.get("client_reference_id"), customer: a.customer, subscription: sub2 }), { created: Math.floor(Date.now() / 1000) + 5 }),
    );
    expect(await outcomeOf(res)).toBe("second_subscription");
    const row = await withTestDb(async (db) => (await db.query<{ plan: string; stripe_subscription_id: string }>("SELECT plan, stripe_subscription_id FROM billing_accounts WHERE org_id = $1", [a.admin.orgId])).rows[0]);
    expect(row).toMatchObject({ plan: "pro", stripe_subscription_id: a.subscription });
  });

  it("cancelling a stray subscription of the same customer doesn't drop a paying company to Free", async () => {
    const a = await proCompany("atk-stray-cancel");
    const stray = newSubscriptionId();
    const res = await sendWebhook(stripeEvent("customer.subscription.deleted", subscription({ id: stray, customer: a.customer, status: "canceled" }), { created: Math.floor(Date.now() / 1000) + 5 }));
    expect(await outcomeOf(res)).toBe("other_subscription");
    expect(await billingRow(a.admin.orgId)).toMatchObject({ plan: "pro", status: "active" });
    expect((await eventsFor(a.admin.orgId)).at(-1)?.outcome).toBe("ignored");
  });

  it("an Enterprise company can't start a checkout, and Stripe events never change its plan", async () => {
    const ent = await newUser("atk-enterprise");
    const fake = fakeStripe();
    const res = await pagePost("/api/billing/checkout", await sessionCookie(ent), { company: ent.orgId, plan: "pro" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("contract_plan");
    expect(fake.checkouts).toHaveLength(0);
    // Even a subscription event for a customer linked to it changes nothing.
    await withTestDb((db) => db.query("UPDATE billing_accounts SET stripe_customer_id = 'cus_testenterprise1' WHERE org_id = $1", [ent.orgId]));
    const ev = await sendWebhook(stripeEvent("customer.subscription.updated", subscription({ id: newSubscriptionId(), customer: "cus_testenterprise1", status: "active", price: env.STRIPE_PRICE_PRO })));
    expect(await outcomeOf(ev)).toBe("contract_plan");
    expect((await billingRow(ent.orgId))!.plan).toBe("enterprise");
  });
});
