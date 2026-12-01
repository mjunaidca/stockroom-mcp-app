// Step 20, prompt 3: Stripe Checkout and the webhook.
// Prompt 5 adds the full attack list (test/billing-attacks.test.ts); these
// prove the happy path and each webhook rule once.
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  billingRow,
  buyPlan,
  checkoutRow,
  completedSession,
  eventsFor,
  fakeStripe,
  newCustomerId,
  newSubscriptionId,
  pagePost,
  sendWebhook,
  stripeEvent,
  subscription,
} from "./billing-helpers";
import { joinCompany, newUser, sessionCookie, type TestUser } from "./users";
import { forStripeLookup } from "../src/platform/db";

let admin: TestUser;
let cookie: Headers;

beforeAll(async () => {
  admin = await newUser("billing-admin", { plan: "free" });
  cookie = await sessionCookie(admin);
});
afterEach(() => vi.restoreAllMocks());

describe("the billing page's API", () => {
  it("needs a signed-in person", async () => {
    const res = await exports.default.fetch(new Request(`${env.BETTER_AUTH_URL}/api/billing/account`));
    expect(res.status).toBe(401);
  });

  it("shows only your own companies, each on Free at first", async () => {
    const res = await exports.default.fetch(new Request(`${env.BETTER_AUTH_URL}/api/billing/account`, { headers: cookie }));
    const view = (await res.json()) as { user: { email: string }; companies: { id: string; role: string; account: { plan: string } }[] };
    expect(view.user.email).toBe(admin.email);
    expect(view.companies.map((c) => c.id)).toEqual([admin.orgId]);
    expect(view.companies[0]).toMatchObject({ role: "owner", account: { plan: "free" } });
  });

  it("refuses a POST from another site, even with your cookie", async () => {
    fakeStripe();
    const res = await pagePost("/api/billing/checkout", cookie, { company: admin.orgId, plan: "inventory" }, "https://evil.example");
    expect(res.status).toBe(403);
  });

  it("creates a Checkout session for this company and stores it before sending you to Stripe", async () => {
    const fake = fakeStripe();
    const res = await pagePost("/api/billing/checkout", cookie, { company: admin.orgId, plan: "inventory" });
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    expect(url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const sent = fake.checkouts.at(-1)!;
    expect(sent.params.get("mode")).toBe("subscription");
    expect(sent.params.get("line_items[0][price]")).toBe(env.STRIPE_PRICE_INVENTORY);
    const row = await checkoutRow(sent.id);
    expect(row).toMatchObject({ org_id: admin.orgId, plan: "inventory", completed_at: null });
    // Our record's ID is what Stripe will send back as client_reference_id.
    expect(sent.params.get("client_reference_id")).toBe(row!.id);
  });
});

describe("the Stripe webhook", () => {
  it("refuses an unsigned or wrongly signed event", async () => {
    const event = stripeEvent("checkout.session.completed", completedSession({ sessionId: "cs_test_x", reference: null, customer: newCustomerId(), subscription: newSubscriptionId() }));
    expect((await sendWebhook(event, "whsec_someone_else")).status).toBe(400);
    const unsigned = await exports.default.fetch(new Request(`${env.BETTER_AUTH_URL}/api/stripe/webhook`, { method: "POST", body: JSON.stringify(event) }));
    expect(unsigned.status).toBe(400);
  });

  it("puts the company on the plan its stored Checkout session was for", async () => {
    const buyer = await newUser("buyer", { plan: "free" });
    const fake = fakeStripe();
    const bought = await buyPlan(await sessionCookie(buyer), buyer.orgId, "inventory", fake);
    expect(bought.response.status).toBe(200);
    expect(await billingRow(buyer.orgId)).toMatchObject({ plan: "inventory", status: "active", stripe_customer_id: bought.customer });
    // Found live: the renewal date comes from the subscription the server
    // reads from Stripe, even when customer.subscription.created was lost.
    expect((await billingRow(buyer.orgId))!.current_period_end).not.toBeNull();
    expect((await checkoutRow(bought.sessionId))!.completed_at).not.toBeNull();
  });

  it("ignores a session it never created (another deployment's, or forged), without a retry", async () => {
    const res = await sendWebhook(
      stripeEvent("checkout.session.completed", completedSession({ sessionId: "cs_test_unknown123", reference: crypto.randomUUID(), customer: newCustomerId(), subscription: newSubscriptionId() })),
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { outcome: string }).outcome).toBe("unknown_session");
  });

  it("ignores another deployment's events quietly", async () => {
    const res = await sendWebhook(
      stripeEvent("customer.subscription.updated", subscription({ id: newSubscriptionId(), customer: newCustomerId(), status: "active", deployment: "stockroom-inventory-staging.example" })),
    );
    expect(((await res.json()) as { outcome: string }).outcome).toBe("other_deployment");
  });

  it("asks Stripe to retry a subscription event that arrives before its checkout", async () => {
    const res = await sendWebhook(stripeEvent("customer.subscription.created", subscription({ id: newSubscriptionId(), customer: newCustomerId(), status: "active" })));
    expect(res.status).toBe(409);
  });

  it("the order seen live: subscription.created before its checkout gets 409, the checkout applies everything, the retry is stale", async () => {
    const buyer = await newUser("live-order", { plan: "free" });
    const fake = fakeStripe();
    const cookie = await sessionCookie(buyer);
    await pagePost("/api/billing/checkout", cookie, { company: buyer.orgId, plan: "inventory" });
    const { id: sessionId, params } = fake.checkouts.at(-1)!;
    const customer = newCustomerId();
    const sub = newSubscriptionId();
    fake.subscriptions.set(sub, subscription({ id: sub, customer, status: "active" }));
    const now = Math.floor(Date.now() / 1000);
    const created = stripeEvent("customer.subscription.created", subscription({ id: sub, customer, status: "active" }), { created: now });
    expect((await sendWebhook(created)).status).toBe(409);
    const completed = stripeEvent("checkout.session.completed", completedSession({ sessionId, reference: params.get("client_reference_id"), customer, subscription: sub }), { created: now + 1 });
    expect((await sendWebhook(completed)).status).toBe(200);
    expect((await (await sendWebhook(created)).json()) as { outcome: string }).toMatchObject({ outcome: "stale" });
    const row = await billingRow(buyer.orgId);
    expect(row).toMatchObject({ plan: "inventory", status: "active" });
    expect(row!.current_period_end).not.toBeNull();
  });

  it("an update keeps the plan, and a deleted subscription drops the company to Free", async () => {
    const buyer = await newUser("changer", { plan: "free" });
    const fake = fakeStripe();
    const bought = await buyPlan(await sessionCookie(buyer), buyer.orgId, "inventory", fake);
    const later = Math.floor(Date.now() / 1000) + 5;
    await sendWebhook(stripeEvent("customer.subscription.updated", subscription({ id: bought.subscription, customer: bought.customer, status: "active", price: env.STRIPE_PRICE_INVENTORY }), { created: later }));
    expect((await billingRow(buyer.orgId))!.plan).toBe("inventory");
    await sendWebhook(stripeEvent("customer.subscription.deleted", subscription({ id: bought.subscription, customer: bought.customer, status: "canceled" }), { created: later + 5 }));
    expect(await billingRow(buyer.orgId)).toMatchObject({ plan: "free", status: "canceled" });
    expect((await eventsFor(buyer.orgId)).map((e) => e.outcome)).toEqual(["applied", "applied", "applied"]);
  });

  it("keeps the plan while Stripe retries a failed payment (past_due)", async () => {
    const buyer = await newUser("pastdue", { plan: "free" });
    const fake = fakeStripe();
    const bought = await buyPlan(await sessionCookie(buyer), buyer.orgId, "inventory", fake);
    await sendWebhook(
      stripeEvent("customer.subscription.updated", subscription({ id: bought.subscription, customer: bought.customer, status: "past_due", price: env.STRIPE_PRICE_INVENTORY }), { created: Math.floor(Date.now() / 1000) + 5 }),
    );
    expect(await billingRow(buyer.orgId)).toMatchObject({ plan: "inventory", status: "past_due" });
  });
});

describe("who may pay", () => {
  it("only an admin of the company starts a checkout or opens the portal", async () => {
    const fake = fakeStripe();
    const plain = await joinCompany(await newUser("plain", { plan: "free" }), admin.orgId, "member");
    const plainCookie = await sessionCookie(plain);
    const res = await pagePost("/api/billing/checkout", plainCookie, { company: admin.orgId, plan: "inventory" });
    expect(res.status).toBe(403);
    const portal = await pagePost("/api/billing/portal", plainCookie, { company: admin.orgId });
    expect(portal.status).toBe(403);
    expect(fake.checkouts.length + fake.portals.length).toBe(0);
  });

  it("a paying company manages its plan in Stripe's portal, not a second checkout", async () => {
    const buyer = await newUser("portal", { plan: "free" });
    const fake = fakeStripe();
    const buyerCookie = await sessionCookie(buyer);
    await buyPlan(buyerCookie, buyer.orgId, "inventory", fake);
    const again = await pagePost("/api/billing/checkout", buyerCookie, { company: buyer.orgId, plan: "inventory" });
    expect(again.status).toBe(409);
    const portal = await pagePost("/api/billing/portal", buyerCookie, { company: buyer.orgId });
    expect(portal.status).toBe(200);
    expect(fake.portals.at(-1)!.get("customer")).toMatch(/^cus_/);
  });
});

describe("the webhook's narrow key into the database", () => {
  it("a session ID opens exactly its own checkout row, read-only, and nothing else", async () => {
    const one = await newUser("key-one", { plan: "free" });
    const two = await newUser("key-two", { plan: "free" });
    const fake = fakeStripe();
    const a = await buyPlan(await sessionCookie(one), one.orgId, "inventory", fake);
    await buyPlan(await sessionCookie(two), two.orgId, "inventory", fake);
    const seen = await forStripeLookup({ kind: "session", id: a.sessionId }, async (tx) => ({
      checkouts: await tx.query<{ org_id: string }>("SELECT org_id FROM billing_checkouts"),
      accounts: await tx.query("SELECT org_id FROM billing_accounts"),
      products: await tx.query("SELECT 1 FROM products"),
    }));
    expect(seen.checkouts.map((r) => r.org_id)).toEqual([one.orgId]);
    expect(seen.accounts).toEqual([]);
    expect(seen.products).toEqual([]);
    await expect(
      forStripeLookup({ kind: "session", id: a.sessionId }, (tx) => tx.query("UPDATE billing_checkouts SET plan = 'inventory'")),
    ).rejects.toThrow(/read-only/);
    const none = await forStripeLookup({ kind: "customer", id: "cus_nobody" }, (tx) => tx.query("SELECT org_id FROM billing_accounts"));
    expect(none).toEqual([]);
  });
});
