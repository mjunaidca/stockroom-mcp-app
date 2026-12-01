// Step 20, prompt 5: the billing attack tests. Each one is a way someone
// (or bad luck) could get a plan they didn't pay for, or keep using one
// they stopped paying for. All must pass before step 20 is done.
//
//   1. the wrong person:   a plain member tries to upgrade the company
//   2. the wrong company:  a webhook for A's checkout, its metadata naming B
//   3. repeated events:    the same event delivered twice
//   4. late events:        an older event arriving after a newer one
//   7. two payments, stray subscriptions and contract plans
//
// Step 21: groups 5 (races on the unit meter) and 6 (queued imports and
// reports stopping when a plan lapses) went with the meter and the sales
// jobs. Their inventory versions return with the plan limits (Prompt H:
// limits counted with the billing row locked) and the import feature
// (SPEC.md 7.1: re-check the importer's role and plan before each batch).
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { callTool } from "./helpers";
import { withTestDb } from "./db";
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

afterEach(() => vi.restoreAllMocks());

const outcomeOf = async (res: Response) => ((await res.json()) as { outcome: string }).outcome;

// A paying company on Inventory, bought through the real path.
async function proCompany(name: string) {
  const admin = await newUser(name, { plan: "free" });
  const cookie = await sessionCookie(admin);
  const bought = await buyPlan(cookie, admin.orgId, "inventory", fakeStripe());
  expect((await billingRow(admin.orgId))!.plan).toBe("inventory");
  return { admin, cookie, ...bought };
}

describe("1. the wrong person", () => {
  it("a member who isn't an admin can't start a checkout, open the portal or get the upgrade link", async () => {
    const owner = await newUser("atk-owner", { plan: "free" });
    const member = await joinCompany(await newUser("atk-member", { plan: "free" }), owner.orgId, "member");
    const fake = fakeStripe();
    const cookie = await sessionCookie(member);
    expect((await pagePost("/api/billing/checkout", cookie, { company: owner.orgId, plan: "inventory" })).status).toBe(403);
    expect((await pagePost("/api/billing/portal", cookie, { company: owner.orgId })).status).toBe(403);
    expect((await callTool("upgrade_plan", { plan: "inventory" }, member)).result?.isError).toBe(true);
    expect(fake.checkouts).toHaveLength(0);
    expect((await billingRow(owner.orgId))?.plan ?? "free").toBe("free");
  });

  it("nobody can start a checkout for a company they don't belong to", async () => {
    const victim = await newUser("atk-victim", { plan: "free" });
    const outsider = await newUser("atk-outsider", { plan: "free" });
    const fake = fakeStripe();
    const res = await pagePost("/api/billing/checkout", await sessionCookie(outsider), { company: victim.orgId, plan: "inventory" });
    expect(res.status).toBe(403);
    expect(fake.checkouts).toHaveLength(0);
  });
});

describe("2. the wrong company", () => {
  it("a completed checkout recorded against A can't change B's plan, even when its metadata names B", async () => {
    const a = await newUser("atk-a", { plan: "free" });
    const b = await newUser("atk-b", { plan: "free" });
    const fake = fakeStripe();
    await pagePost("/api/billing/checkout", await sessionCookie(a), { company: a.orgId, plan: "inventory" });
    const { id: sessionId, params } = fake.checkouts.at(-1)!;
    fake.subscriptions.set("sub_testattack1", subscription({ id: "sub_testattack1", customer: "cus_testattack1", status: "active", price: env.STRIPE_PRICE_INVENTORY }));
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
    expect((await billingRow(a.orgId))!.plan).toBe("inventory");
    expect(await billingRow(b.orgId)).toBeUndefined();
  });

  it("a forged client_reference_id (B's record) on A's session changes nobody's plan", async () => {
    const a = await newUser("atk-ref-a", { plan: "free" });
    const b = await newUser("atk-ref-b", { plan: "free" });
    const fake = fakeStripe();
    await pagePost("/api/billing/checkout", await sessionCookie(a), { company: a.orgId, plan: "inventory" });
    const sessionA = fake.checkouts.at(-1)!.id;
    await pagePost("/api/billing/checkout", await sessionCookie(b), { company: b.orgId, plan: "inventory" });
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
      stripeEvent("customer.subscription.updated", { ...subscription({ id: a.subscription, customer: a.customer, status: "active", price: env.STRIPE_PRICE_INVENTORY }), metadata: { stockroom_deployment: new URL(env.BETTER_AUTH_URL).host, org_id: b.orgId } }, { created: Math.floor(Date.now() / 1000) + 5 }),
    );
    expect((await billingRow(a.admin.orgId))!.plan).toBe("inventory");
    expect(await billingRow(b.orgId)).toBeUndefined();
  });
});

describe("3. repeated events", () => {
  it("the same event delivered twice changes the plan once", async () => {
    const a = await proCompany("atk-dup");
    const event = stripeEvent("customer.subscription.deleted", subscription({ id: a.subscription, customer: a.customer, status: "canceled" }), { created: Math.floor(Date.now() / 1000) + 5 });
    expect(await outcomeOf(await sendWebhook(event))).toBe("applied");
    // Meanwhile the company buys again (a new subscription, newer events)...
    await withTestDb((db) => db.query("UPDATE billing_accounts SET plan = 'inventory', status = 'active' WHERE org_id = $1", [a.admin.orgId]));
    // ...and Stripe delivers the old cancellation again: nothing changes.
    expect(await outcomeOf(await sendWebhook(event))).toBe("duplicate");
    expect((await billingRow(a.admin.orgId))!.plan).toBe("inventory");
    expect((await eventsFor(a.admin.orgId)).filter((e) => e.event_id === event.id)).toHaveLength(1);
  });

  it("two deliveries of one event at the same moment still apply it once", async () => {
    const a = await proCompany("atk-dup-race");
    const event = stripeEvent("customer.subscription.updated", subscription({ id: a.subscription, customer: a.customer, status: "active", price: env.STRIPE_PRICE_INVENTORY }), { created: Math.floor(Date.now() / 1000) + 5 });
    const outcomes = await Promise.all([sendWebhook(event), sendWebhook(event)].map(async (p) => outcomeOf(await p)));
    expect(outcomes.sort()).toEqual(["applied", "duplicate"]);
  });
});

describe("4. late events", () => {
  it("an older event arriving after a newer one doesn't undo it", async () => {
    const a = await proCompany("atk-late");
    const now = Math.floor(Date.now() / 1000);
    // Created at :10, payment recovered (active); created at :05, the
    // older "payment failed" (past_due) update, arriving second.
    const newer = stripeEvent("customer.subscription.updated", subscription({ id: a.subscription, customer: a.customer, status: "active", price: env.STRIPE_PRICE_INVENTORY }), { created: now + 10 });
    const older = stripeEvent("customer.subscription.updated", subscription({ id: a.subscription, customer: a.customer, status: "past_due", price: env.STRIPE_PRICE_INVENTORY }), { created: now + 5 });
    expect(await outcomeOf(await sendWebhook(newer))).toBe("applied");
    expect(await outcomeOf(await sendWebhook(older))).toBe("stale");
    expect(await billingRow(a.admin.orgId)).toMatchObject({ plan: "inventory", status: "active" });
    expect((await eventsFor(a.admin.orgId)).find((e) => e.event_id === older.id)?.outcome).toBe("stale");
  });

  it("a cancellation that arrives late still can't undo a newer purchase", async () => {
    const a = await proCompany("atk-late-cancel");
    const now = Math.floor(Date.now() / 1000);
    await sendWebhook(stripeEvent("customer.subscription.updated", subscription({ id: a.subscription, customer: a.customer, status: "active", price: env.STRIPE_PRICE_INVENTORY }), { created: now + 20 }));
    await sendWebhook(stripeEvent("customer.subscription.deleted", subscription({ id: a.subscription, customer: a.customer, status: "canceled" }), { created: now + 10 }));
    expect((await billingRow(a.admin.orgId))!.plan).toBe("inventory");
  });
});

describe("7. two payments, stray subscriptions and contract plans (review of step 20)", () => {
  it("starting a second checkout expires the first, and both use the company's one Stripe customer", async () => {
    const admin = await newUser("atk-two-tabs", { plan: "free" });
    const cookie = await sessionCookie(admin);
    const fake = fakeStripe();
    await pagePost("/api/billing/checkout", cookie, { company: admin.orgId, plan: "inventory" });
    await pagePost("/api/billing/checkout", cookie, { company: admin.orgId, plan: "inventory" });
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
    await pagePost("/api/billing/checkout", a.cookie, { company: a.admin.orgId, plan: "inventory" });
    await withTestDb((db) => db.query("UPDATE billing_accounts SET status = 'active', plan = 'inventory' WHERE org_id = $1", [a.admin.orgId]));
    const { id: sessionId, params } = fake.checkouts.at(-1)!;
    const sub2 = newSubscriptionId();
    fake.subscriptions.set(sub2, subscription({ id: sub2, customer: a.customer, status: "active", price: env.STRIPE_PRICE_INVENTORY }));
    const res = await sendWebhook(
      stripeEvent("checkout.session.completed", completedSession({ sessionId, reference: params.get("client_reference_id"), customer: a.customer, subscription: sub2 }), { created: Math.floor(Date.now() / 1000) + 5 }),
    );
    expect(await outcomeOf(res)).toBe("second_subscription");
    const row = await withTestDb(async (db) => (await db.query<{ plan: string; stripe_subscription_id: string }>("SELECT plan, stripe_subscription_id FROM billing_accounts WHERE org_id = $1", [a.admin.orgId])).rows[0]);
    expect(row).toMatchObject({ plan: "inventory", stripe_subscription_id: a.subscription });
  });

  it("cancelling a stray subscription of the same customer doesn't drop a paying company to Free", async () => {
    const a = await proCompany("atk-stray-cancel");
    const stray = newSubscriptionId();
    const res = await sendWebhook(stripeEvent("customer.subscription.deleted", subscription({ id: stray, customer: a.customer, status: "canceled" }), { created: Math.floor(Date.now() / 1000) + 5 }));
    expect(await outcomeOf(res)).toBe("other_subscription");
    expect(await billingRow(a.admin.orgId)).toMatchObject({ plan: "inventory", status: "active" });
    expect((await eventsFor(a.admin.orgId)).at(-1)?.outcome).toBe("ignored");
  });

  it("an Enterprise company can't start a checkout, and Stripe events never change its plan", async () => {
    const ent = await newUser("atk-enterprise", { plan: "enterprise" });
    const fake = fakeStripe();
    const res = await pagePost("/api/billing/checkout", await sessionCookie(ent), { company: ent.orgId, plan: "inventory" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { code: string }).code).toBe("contract_plan");
    expect(fake.checkouts).toHaveLength(0);
    // Even a subscription event for a customer linked to it changes nothing.
    await withTestDb((db) => db.query("UPDATE billing_accounts SET stripe_customer_id = 'cus_testenterprise1' WHERE org_id = $1", [ent.orgId]));
    const ev = await sendWebhook(stripeEvent("customer.subscription.updated", subscription({ id: newSubscriptionId(), customer: "cus_testenterprise1", status: "active", price: env.STRIPE_PRICE_INVENTORY })));
    expect(await outcomeOf(ev)).toBe("contract_plan");
    expect((await billingRow(ent.orgId))!.plan).toBe("enterprise");
  });
});
