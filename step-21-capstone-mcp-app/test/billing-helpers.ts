// Step 20: Stripe in tests, with no network and no real key.
//   fakeStripe()       answers the two Stripe API calls our server makes
//                      (create a Checkout session, open the portal) and
//                      records what we sent
//   stripeEvent(...)   builds an event shaped like Stripe's
//   sendWebhook(...)   signs it with the test endpoint secret, exactly as
//                      Stripe does, and POSTs it to /api/stripe/webhook
import { env, exports } from "cloudflare:workers";
import Stripe from "stripe";
import { vi } from "vitest";
import { withTestDb } from "./db";

export const DEPLOYMENT = new URL(env.BETTER_AUTH_URL).host;

export interface FakeStripe {
  checkouts: { id: string; params: URLSearchParams }[];
  portals: URLSearchParams[];
  // Subscriptions Stripe "has", by ID (what GET /v1/subscriptions/:id returns).
  subscriptions: Map<string, Record<string, unknown>>;
  // Customers created, by idempotency key (the same key gives the same customer, like Stripe).
  customers: Map<string, string>;
  // Checkout sessions our server expired.
  expired: string[];
}

let n = 0;
const nextId = (prefix: string) => `${prefix}_test${Date.now().toString(36)}${(n++).toString(36)}`;

export function fakeStripe(): FakeStripe {
  const fake: FakeStripe = { checkouts: [], portals: [], subscriptions: new Map(), customers: new Map(), expired: [] };
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "api.stripe.com") return real(input, init);
    const params = new URLSearchParams(String(init?.body ?? ""));
    if (url.pathname === "/v1/checkout/sessions") {
      const id = nextId("cs");
      fake.checkouts.push({ id, params });
      return Response.json({ id, object: "checkout.session", mode: "subscription", url: `https://checkout.stripe.com/c/pay/${id}` });
    }
    if (url.pathname === "/v1/customers") {
      const headers = new Headers(input instanceof Request ? input.headers : init?.headers);
      const key = headers.get("idempotency-key") ?? nextId("key");
      if (!fake.customers.has(key)) fake.customers.set(key, nextId("cus"));
      return Response.json({ id: fake.customers.get(key), object: "customer" });
    }
    const expire = /^\/v1\/checkout\/sessions\/(cs_[A-Za-z0-9_]+)\/expire$/.exec(url.pathname);
    if (expire) {
      fake.expired.push(expire[1]!);
      return Response.json({ id: expire[1], object: "checkout.session", status: "expired" });
    }
    const sub = /^\/v1\/subscriptions\/(sub_[A-Za-z0-9]+)$/.exec(url.pathname);
    if (sub && (init?.method ?? "GET") === "GET") {
      const found = fake.subscriptions.get(sub[1]!);
      return found ? Response.json(found) : Response.json({ error: { message: "No such subscription" } }, { status: 404 });
    }
    if (url.pathname === "/v1/billing_portal/sessions") {
      fake.portals.push(params);
      return Response.json({ id: nextId("bps"), object: "billing_portal.session", url: "https://billing.stripe.com/p/session/test" });
    }
    return Response.json({ error: { message: `fake Stripe has no ${url.pathname}` } }, { status: 404 });
  });
  return fake;
}

export const newCustomerId = () => nextId("cus");
export const newSubscriptionId = () => nextId("sub");

// An event as Stripe would send it. `created` in seconds, like Stripe.
export function stripeEvent(type: string, object: Record<string, unknown>, opts: { id?: string; created?: number } = {}): Record<string, unknown> {
  return {
    id: opts.id ?? nextId("evt"),
    object: "event",
    type,
    created: opts.created ?? Math.floor(Date.now() / 1000),
    livemode: false,
    data: { object },
  };
}

export function completedSession(o: { sessionId: string; reference: string | null; customer: string; subscription: string; deployment?: string; metadata?: Record<string, string> }) {
  return {
    id: o.sessionId,
    object: "checkout.session",
    mode: "subscription",
    client_reference_id: o.reference,
    customer: o.customer,
    subscription: o.subscription,
    metadata: { stockroom_deployment: o.deployment ?? DEPLOYMENT, ...o.metadata },
  };
}

export function subscription(o: { id: string; customer: string; status: string; price?: string; cancelAtPeriodEnd?: boolean; deployment?: string }) {
  return {
    id: o.id,
    object: "subscription",
    customer: o.customer,
    status: o.status,
    cancel_at_period_end: o.cancelAtPeriodEnd ?? false,
    metadata: { stockroom_deployment: o.deployment ?? DEPLOYMENT },
    items: { object: "list", data: [{ id: "si_test", price: { id: o.price ?? env.STRIPE_PRICE_INVENTORY }, current_period_end: Math.floor(Date.now() / 1000) + 30 * 86400 }] },
  };
}

const crypto = Stripe.createSubtleCryptoProvider();

export async function sendWebhook(event: Record<string, unknown>, secret: string = env.STRIPE_WEBHOOK_SECRET): Promise<Response> {
  const payload = JSON.stringify(event);
  const header = await Stripe.webhooks.generateTestHeaderStringAsync({ payload, secret, cryptoProvider: crypto });
  return exports.default.fetch(
    new Request(`${env.BETTER_AUTH_URL}/api/stripe/webhook`, { method: "POST", headers: { "stripe-signature": header, "content-type": "application/json" }, body: payload }),
  );
}

// The company's billing row and stored checkouts, read as the database owner.
export const billingRow = (orgId: string) =>
  withTestDb(async (db) => (await db.query<{ plan: string; status: string; stripe_customer_id: string | null; last_event_at: Date | null; current_period_end: Date | null }>(`SELECT plan, status, stripe_customer_id, last_event_at, current_period_end FROM billing_accounts WHERE org_id = $1`, [orgId])).rows[0]);

export const checkoutRow = (sessionId: string) =>
  withTestDb(async (db) => (await db.query<{ id: string; org_id: string; plan: string; completed_at: Date | null }>(`SELECT id, org_id, plan, completed_at FROM billing_checkouts WHERE stripe_session_id = $1`, [sessionId])).rows[0]);

export const eventsFor = (orgId: string) =>
  withTestDb(async (db) => (await db.query<{ event_id: string; outcome: string }>(`SELECT event_id, outcome FROM stripe_events WHERE org_id = $1 ORDER BY processed_at`, [orgId])).rows);

// A POST from our own billing page, as the signed-in person.
export function pagePost(path: string, cookie: Headers, body: unknown, origin = new URL(env.BETTER_AUTH_URL).origin): Promise<Response> {
  const headers = new Headers(cookie);
  headers.set("content-type", "application/json");
  if (origin) headers.set("origin", origin);
  return exports.default.fetch(new Request(`${env.BETTER_AUTH_URL}${path}`, { method: "POST", headers, body: JSON.stringify(body) }));
}

// Buys a plan for a company end to end: the admin's checkout, then Stripe's
// checkout.session.completed. Returns the Stripe ids for later events.
export async function buyPlan(cookie: Headers, orgId: string, plan: "inventory", fake: FakeStripe) {
  const res = await pagePost("/api/billing/checkout", cookie, { company: orgId, plan });
  if (!res.ok) throw new Error(`checkout failed: ${res.status} ${await res.text()}`);
  const { id: sessionId, params } = fake.checkouts.at(-1)!;
  const reference = params.get("client_reference_id");
  // The customer our server made for this company (one per company).
  const customer = params.get("customer") ?? newCustomerId();
  const sub = newSubscriptionId();
  // What Stripe would hold once the checkout is paid.
  fake.subscriptions.set(sub, subscription({ id: sub, customer, status: "active", price: params.get("line_items[0][price]") ?? env.STRIPE_PRICE_INVENTORY }));
  const response = await sendWebhook(stripeEvent("checkout.session.completed", completedSession({ sessionId, reference, customer, subscription: sub })));
  return { sessionId, reference, customer, subscription: sub, response };
}
