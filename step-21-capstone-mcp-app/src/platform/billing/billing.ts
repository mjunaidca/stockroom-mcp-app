// Step 20: plans and payment, with Stripe (test mode).
//
// The gym from DISCUSSION.md: the front desk (this server) decides who may
// train; the bank (Stripe) takes the money on its own page and tells us by a
// sealed letter (a signed webhook). Three rules hold everything up:
//
//   1. Payment never happens in the chat or in a widget. Our /billing page
//      (signed-in admins only) asks Stripe for a Checkout session for ONE
//      company and sends the browser to Stripe's own page.
//   2. A plan changes ONLY when a Stripe event whose signature we verified
//      says so. Never because the model, a widget or a browser said so.
//   3. The webhook finds the company from OUR records (the Checkout session
//      we stored, or the Stripe customer we linked), never from metadata or
//      anything else in the event that a sender could choose.
//
// Where: the billing tables live in the SHARED Neon database for every
// company (0017_billing.sql), so every function here routes there, whatever
// the company's tier.
import Stripe from "stripe";
import { env } from "cloudflare:workers";
import { forStripeLookup, forTenant, type TenantRoute, type TenantTx } from "../db";
import { PLANS, isPlan, type PaidPlan, type Plan } from "../plans";
import { currentTenant } from "../tenant";
import { companyUsage } from "./usage";

// Billing rows always live in the shared database (see the header).
function billingRoute(orgId: string): TenantRoute {
  return { orgId, tier: "shared", hyperdriveBinding: null };
}

// One Stripe client per Worker copy: configuration only, no request data.
// The fetch client and Web Crypto are what Workers have (no Node http).
let client: Stripe | null = null;
export function stripe(): Stripe {
  if (!env.STRIPE_SECRET_KEY) throw new BillingError("not_configured", "Billing is not set up on this server yet.");
  // Test mode only in this bootcamp (README): refuse a live key outright.
  if (!env.STRIPE_SECRET_KEY.startsWith("sk_test_") && !env.STRIPE_SECRET_KEY.startsWith("rk_test_")) {
    throw new BillingError("not_configured", "Only Stripe test-mode keys are accepted.");
  }
  // fetch is looked up on every call (not captured once), so the tests'
  // stand-in for Stripe's API is the one in force when the call happens.
  client ??= new Stripe(env.STRIPE_SECRET_KEY, { httpClient: Stripe.createFetchHttpClient((input, init) => fetch(input, init)), maxNetworkRetries: 1 });
  return client;
}

const webCrypto = Stripe.createSubtleCryptoProvider();

export class BillingError extends Error {
  constructor(
    readonly code: "not_configured" | "not_admin" | "not_a_member" | "no_subscription" | "already_on_plan" | "contract_plan",
    message: string,
  ) {
    super(message);
    this.name = "BillingError";
  }
}

// Which Stripe price is which plan. Price IDs are not secrets: vars in
// wrangler.jsonc (staging and production can use different ones).
function priceFor(plan: PaidPlan): string {
  const price = plan === "pro" ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_TEAM;
  if (!price) throw new BillingError("not_configured", `No Stripe price is set for the ${PLANS[plan].name} plan.`);
  return price;
}

function planForPrice(price: string | undefined): PaidPlan | null {
  if (price && price === env.STRIPE_PRICE_PRO) return "pro";
  if (price && price === env.STRIPE_PRICE_TEAM) return "team";
  return null;
}

// This deployment's name on Stripe objects. Staging and production share
// one Stripe test account, so each receives the other's events too; this
// tag says which server made a subscription, so the other one ignores it
// quietly instead of asking Stripe to retry for three days. It only ROUTES
// an event to a server; the company still comes from our own records.
function deploymentTag(): string {
  return new URL(env.BETTER_AUTH_URL).host;
}

// ---- Reading a company's plan ------------------------------------------------

export interface BillingAccount {
  plan: Plan;
  status: string;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  hasStripeCustomer: boolean;
}

export const FREE_ACCOUNT: BillingAccount = { plan: "free", status: "none", currentPeriodEnd: null, cancelAtPeriodEnd: false, hasStripeCustomer: false };

// A company with no row is on Free.
export async function readAccount(orgId: string): Promise<BillingAccount> {
  return forTenant(billingRoute(orgId), "read", async (tx) => readAccountIn(tx));
}

async function readAccountIn(tx: Pick<TenantTx, "query" | "orgId">): Promise<BillingAccount> {
  const [row] = await tx.query<{ plan: string; status: string; current_period_end: Date | null; cancel_at_period_end: boolean; stripe_customer_id: string | null }>(
    `SELECT plan, status, current_period_end, cancel_at_period_end, stripe_customer_id FROM billing_accounts WHERE org_id = $1`,
    [tx.orgId],
  );
  if (!row) return FREE_ACCOUNT;
  return {
    plan: isPlan(row.plan) ? row.plan : "free",
    status: row.status,
    currentPeriodEnd: row.current_period_end?.toISOString() ?? null,
    cancelAtPeriodEnd: row.cancel_at_period_end,
    hasStripeCustomer: row.stripe_customer_id !== null,
  };
}

// ---- Starting a payment (only from our /billing page) -----------------------

// Who is asking, fresh from D1: a member of this company, and an admin.
// Throws a BillingError the page shows as it is.
async function requireAdmin(orgId: string, userId: string, requestId: string): Promise<void> {
  const resolved = await currentTenant(orgId, userId, requestId);
  if (!resolved.ok) throw new BillingError("not_a_member", "You are not a member of this company.");
  if (resolved.ctx.role !== "admin") {
    throw new BillingError("not_admin", "Only an admin of this company can change its plan. Ask an admin to do it.");
  }
}

export async function startCheckout(input: { orgId: string; userId: string; plan: PaidPlan; requestId: string }): Promise<{ url: string }> {
  await requireAdmin(input.orgId, input.userId, input.requestId);
  const route = billingRoute(input.orgId);
  const account = await readAccount(input.orgId);
  // Review fix: a plan set by contract (Enterprise, db:plan) is never bought
  // or replaced through Checkout.
  if (account.plan === "enterprise") {
    throw new BillingError("contract_plan", "This company's plan is set by contract (Enterprise). Contact Stockroom to change it.");
  }
  // A company that already pays changes plans in Stripe's portal (upgrade,
  // downgrade, cancel), so it never ends up with two subscriptions.
  if (account.status !== "none" && account.status !== "canceled" && account.plan !== "free") {
    throw new BillingError("already_on_plan", `This company is on the ${PLANS[account.plan].name} plan already. Use "Manage billing" to change it.`);
  }
  // Review fix: ONE Stripe customer per company, made before the first
  // checkout and reused for every later one. Two tabs (or two admins)
  // starting at once get the same customer (Stripe's idempotency key, per
  // company), so every subscription and invoice shows in one portal.
  const customer = await customerFor(input.orgId);
  // Review fix: only one checkout per company can be paid. Starting a new
  // one expires the company's other open ones at Stripe (Pro in one tab,
  // Team in another: only the latest can still be paid).
  const open = await forTenant(route, "read", (tx) =>
    tx.query<{ stripe_session_id: string }>(
      `SELECT stripe_session_id FROM billing_checkouts WHERE org_id = $1 AND completed_at IS NULL AND created_at > now() - interval '24 hours'`,
      [tx.orgId],
    ),
  );
  await Promise.all(open.map((o) => stripe().checkout.sessions.expire(o.stripe_session_id).catch(() => null)));
  const id = crypto.randomUUID();
  const session = await stripe().checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: priceFor(input.plan), quantity: 1 }],
    // Our record's ID: Stripe sends it back in the webhook, and it must
    // match the row we store below, together with the session ID.
    client_reference_id: id,
    customer,
    // Routing only (see deploymentTag); never used to pick a company.
    metadata: { stockroom_deployment: deploymentTag() },
    subscription_data: { metadata: { stockroom_deployment: deploymentTag() } },
    success_url: `${env.BETTER_AUTH_URL}/billing?company=${encodeURIComponent(input.orgId)}&paid=1`,
    cancel_url: `${env.BETTER_AUTH_URL}/billing?company=${encodeURIComponent(input.orgId)}`,
  });
  if (!session.url) throw new Error("Stripe returned a Checkout session without a URL");
  await forTenant(route, "write", (tx) =>
    tx.query(`INSERT INTO billing_checkouts (id, org_id, user_id, plan, stripe_session_id) VALUES ($1, $2, $3, $4, $5)`, [
      id,
      tx.orgId,
      input.userId,
      input.plan,
      session.id,
    ]),
  );
  return { url: session.url };
}

// The company's Stripe customer: the stored one, or a new one stored now.
async function customerFor(orgId: string): Promise<string> {
  const route = billingRoute(orgId);
  const [row] = await forTenant(route, "read", (tx) =>
    tx.query<{ stripe_customer_id: string | null }>(`SELECT stripe_customer_id FROM billing_accounts WHERE org_id = $1`, [tx.orgId]),
  );
  if (row?.stripe_customer_id) return row.stripe_customer_id;
  // The idempotency key makes two simultaneous calls get the same customer.
  // The company ID goes to Stripe only as this key, never as anything we
  // read back to decide which company an event is for.
  const created = await stripe().customers.create({ metadata: { stockroom_deployment: deploymentTag() } }, { idempotencyKey: `stockroom-customer-${deploymentTag()}-${orgId}` });
  const [saved] = await forTenant(route, "write", (tx) =>
    tx.query<{ stripe_customer_id: string }>(
      `INSERT INTO billing_accounts (org_id, stripe_customer_id) VALUES ($1, $2)
       ON CONFLICT (org_id) DO UPDATE SET stripe_customer_id = COALESCE(billing_accounts.stripe_customer_id, EXCLUDED.stripe_customer_id)
       RETURNING stripe_customer_id`,
      [tx.orgId, created.id],
    ),
  );
  return saved!.stripe_customer_id;
}

// Stripe's own "manage my plan" page: change plan, cancel, card, invoices.
export async function openPortal(input: { orgId: string; userId: string; requestId: string }): Promise<{ url: string }> {
  await requireAdmin(input.orgId, input.userId, input.requestId);
  const rows = await forTenant(billingRoute(input.orgId), "read", (tx) =>
    tx.query<{ stripe_customer_id: string | null }>(`SELECT stripe_customer_id FROM billing_accounts WHERE org_id = $1`, [tx.orgId]),
  );
  const customer = rows[0]?.stripe_customer_id;
  if (!customer) throw new BillingError("no_subscription", "This company has never paid, so there is nothing to manage yet. Choose a plan first.");
  const portal = await stripe().billingPortal.sessions.create({
    customer,
    // Our portal settings (scripts/stripe-setup.ts): which plans a company
    // may switch between. Without it Stripe uses the account's default.
    ...(env.STRIPE_PORTAL_CONFIG ? { configuration: env.STRIPE_PORTAL_CONFIG } : {}),
    return_url: `${env.BETTER_AUTH_URL}/billing?company=${encodeURIComponent(input.orgId)}`,
  });
  return { url: portal.url };
}

// ---- The webhook --------------------------------------------------------------

// What happened to one event, for the log line and the tests.
export type WebhookOutcome =
  | "applied"
  | "duplicate"
  | "stale"
  | "ignored_type"
  | "other_deployment"
  | "unknown_session"
  | "reference_mismatch"
  | "unknown_customer"
  | "second_subscription"
  | "other_subscription"
  | "contract_plan";

// POST /api/stripe/webhook. Stripe retries any answer that isn't 2xx, so:
// a bad signature is 400 (never retried into success), anything we decided
// to ignore is 200, and "not yet" (a subscription for a customer we haven't
// linked, because checkout.session.completed hasn't arrived) is 409, which
// Stripe retries later.
export async function handleStripeWebhook(request: Request): Promise<Response> {
  const signature = request.headers.get("stripe-signature");
  // The RAW body: the signature covers these exact bytes, so we must not
  // parse and re-serialise it before checking.
  const body = await request.text();
  if (!signature || !env.STRIPE_WEBHOOK_SECRET) return new Response("missing signature", { status: 400 });
  let event: Stripe.Event;
  try {
    // Checks the HMAC with our endpoint's secret AND that the timestamp is
    // within 5 minutes, so an old captured event can't be replayed later.
    event = await Stripe.webhooks.constructEventAsync(body, signature, env.STRIPE_WEBHOOK_SECRET, undefined, webCrypto);
  } catch {
    console.error(JSON.stringify({ event: "stripe_webhook_refused", reason: "bad_signature" }));
    return new Response("bad signature", { status: 400 });
  }
  const outcome = await applyStripeEvent(event);
  console.log(JSON.stringify({ event: "stripe_webhook", type: event.type, stripeEvent: event.id, outcome: outcome.outcome, orgId: outcome.orgId }));
  if (outcome.outcome === "unknown_customer") return new Response("not yet", { status: 409 });
  return Response.json({ received: true, outcome: outcome.outcome });
}

// Separate from the HTTP part so tests can feed events in directly too.
export async function applyStripeEvent(event: Stripe.Event): Promise<{ outcome: WebhookOutcome; orgId?: string }> {
  switch (event.type) {
    case "checkout.session.completed":
      return checkoutCompleted(event, event.data.object);
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      return subscriptionChanged(event, event.data.object);
    default:
      // Stripe sends many event types; we subscribe to these four only, and
      // ignore anything else that arrives.
      return { outcome: "ignored_type" };
  }
}

async function checkoutCompleted(event: Stripe.Event, session: Stripe.Checkout.Session): Promise<{ outcome: WebhookOutcome; orgId?: string }> {
  if (session.mode !== "subscription") return { outcome: "ignored_type" };
  if (session.metadata?.stockroom_deployment !== deploymentTag()) return { outcome: "other_deployment" };
  // Rule 3: the company comes from the session WE stored, found by the
  // session ID Stripe signed. Metadata is never read for it.
  const [row] = await forStripeLookup({ kind: "session", id: session.id }, (tx) =>
    tx.query<{ id: string; org_id: string; plan: PaidPlan }>(`SELECT id, org_id, plan FROM billing_checkouts WHERE stripe_session_id = $1`, [session.id]),
  );
  if (!row) return { outcome: "unknown_session" };
  // Both keys must agree: the session ID and our own record's ID that we
  // gave Stripe as client_reference_id (Muhammad's belt and braces).
  if (session.client_reference_id !== row.id) {
    console.error(JSON.stringify({ event: "stripe_webhook_refused", reason: "reference_mismatch", orgId: row.org_id, stripeEvent: event.id }));
    return { outcome: "reference_mismatch", orgId: row.org_id };
  }
  const customer = typeof session.customer === "string" ? session.customer : session.customer?.id;
  const subscription = typeof session.subscription === "string" ? session.subscription : session.subscription?.id;
  // Found in the live test (NOTES.md): Stripe sent customer.subscription.created
  // BEFORE this event; we answered "not yet" (409), applied this one, and
  // the retry then arrived older than what we had applied, so it was
  // (rightly) recorded as stale, and the renewal date it carried was lost.
  // So the completed checkout reads the subscription itself from Stripe
  // (by the ID in this signed event) and saves everything at once. If Stripe
  // can't be reached, this throws: we answer 500 and Stripe retries.
  const sub = subscription ? await stripe().subscriptions.retrieve(subscription) : null;
  const item = sub?.items.data[0];
  let refused: WebhookOutcome | null = null;
  const outcome = await applyOnce(row.org_id, event, async (tx) => {
    const [current] = await tx.query<{ plan: string; status: string; stripe_subscription_id: string | null }>(
      `SELECT plan, status, stripe_subscription_id FROM billing_accounts WHERE org_id = $1`,
      [tx.orgId],
    );
    // Review fix: a contract plan is never replaced by a payment.
    if (current?.plan === "enterprise") {
      refused = "contract_plan";
      return false;
    }
    // Review fix: a SECOND paid subscription (two checkouts paid at the same
    // moment, before the expiry above could stop one) never replaces the one
    // we have; it is logged for a refund.
    if (current?.stripe_subscription_id && subscription && current.stripe_subscription_id !== subscription && PAYING.has(current.status)) {
      refused = "second_subscription";
      console.error(JSON.stringify({ event: "stripe_double_payment", orgId: tx.orgId, keep: current.stripe_subscription_id, refund: subscription }));
      return false;
    }
    await tx.query(
      `UPDATE billing_accounts
          SET plan = $2, status = $5, stripe_customer_id = COALESCE($3, stripe_customer_id),
              stripe_subscription_id = COALESCE($4, stripe_subscription_id),
              current_period_end = $6, cancel_at_period_end = $7, updated_at = now()
        WHERE org_id = $1`,
      [
        tx.orgId,
        // The plan this checkout was for (our row); the price only confirms it.
        planForPrice(item?.price.id) ?? row.plan,
        customer ?? null,
        subscription ?? null,
        sub?.status ?? "active",
        item?.current_period_end ? new Date(item.current_period_end * 1000) : null,
        sub?.cancel_at_period_end ?? false,
      ],
    );
    await tx.query(`UPDATE billing_checkouts SET completed_at = now() WHERE id = $1 AND org_id = $2`, [row.id, tx.orgId]);
  });
  return { outcome: outcome === "applied" && refused ? refused : outcome, orgId: row.org_id };
}

// Stripe statuses that mean "still paying" (past_due: a payment failed and
// Stripe is retrying; we keep the plan through Stripe's retry window).
const PAYING = new Set(["active", "trialing", "past_due"]);
// Statuses that end the paid plan.
const ENDED = new Set(["canceled", "unpaid", "incomplete_expired"]);

async function subscriptionChanged(event: Stripe.Event, sub: Stripe.Subscription): Promise<{ outcome: WebhookOutcome; orgId?: string }> {
  if (sub.metadata?.stockroom_deployment !== deploymentTag()) return { outcome: "other_deployment" };
  const customer = typeof sub.customer === "string" ? sub.customer : sub.customer.id;
  // Rule 3 again: the company is the one WE linked to this Stripe customer
  // when its checkout completed.
  const [row] = await forStripeLookup({ kind: "customer", id: customer }, (tx) =>
    tx.query<{ org_id: string }>(`SELECT org_id FROM billing_accounts WHERE stripe_customer_id = $1`, [customer]),
  );
  // Stripe sends customer.subscription.created before (or alongside)
  // checkout.session.completed, which is what links the customer. "Not yet":
  // 409 makes Stripe deliver it again later, by when the link exists.
  if (!row) return { outcome: "unknown_customer" };
  const item = sub.items.data[0];
  const pricePlan = planForPrice(item?.price.id);
  const ended = event.type === "customer.subscription.deleted" || ENDED.has(sub.status);
  let refused: WebhookOutcome | null = null;
  const outcome = await applyOnce(row.org_id, event, async (tx) => {
    const [current] = await tx.query<{ plan: string; stripe_subscription_id: string | null }>(
      `SELECT plan, stripe_subscription_id FROM billing_accounts WHERE org_id = $1`,
      [tx.orgId],
    );
    // Review fix: a contract plan is never changed by Stripe.
    if (current?.plan === "enterprise") {
      refused = "contract_plan";
      return false;
    }
    // Review fix: only events for THE subscription we keep change the plan.
    // Before, any subscription of this customer did, so cancelling a stray
    // second one dropped a paying company to Free.
    if (current?.stripe_subscription_id && current.stripe_subscription_id !== sub.id) {
      refused = "other_subscription";
      return false;
    }
    // The plan: Free when the subscription ended; the price's plan while
    // paying; unchanged otherwise (for example "incomplete": the first
    // payment hasn't gone through, so nothing has been bought yet).
    const plan: Plan | null = ended ? "free" : PAYING.has(sub.status) ? pricePlan : null;
    await tx.query(
      `UPDATE billing_accounts
          SET plan = COALESCE($2, plan), status = $3, stripe_subscription_id = $4,
              current_period_end = $5, cancel_at_period_end = $6, updated_at = now()
        WHERE org_id = $1`,
      [
        tx.orgId,
        plan,
        ended ? "canceled" : sub.status,
        sub.id,
        item?.current_period_end ? new Date(item.current_period_end * 1000) : null,
        sub.cancel_at_period_end,
      ],
    );
  });
  return { outcome: outcome === "applied" && refused ? refused : outcome, orgId: row.org_id };
}

// Applies one event to one company at most once, and never lets an older
// event undo a newer one. All in ONE transaction for that company:
//   1. make sure the company has an account row, then lock it (FOR UPDATE),
//      so two deliveries for the same company take turns;
//   2. seen this event ID before? -> "duplicate", change nothing;
//   3. created before the last event we applied? -> record it as "stale";
//   4. otherwise apply, and remember this event's time.
// Stripe's `created` is in whole seconds, so two events in the same second
// both apply, in arrival order; only a strictly older one is stale.
async function applyOnce(orgId: string, event: Stripe.Event, apply: (tx: TenantTx) => Promise<void | false>): Promise<"applied" | "duplicate" | "stale"> {
  const outcome = await applyOnceIn(orgId, event, apply);
  // The company's meter keeps a copy of the plan (src/platform/billing/usage.ts): drop it so
  // the next call reads the new plan from Neon. If this fails, the copy
  // expires by itself within 5 minutes.
  if (outcome === "applied") await companyUsage({ orgId }).forgetPlan().catch(() => {});
  return outcome;
}

async function applyOnceIn(orgId: string, event: Stripe.Event, apply: (tx: TenantTx) => Promise<void | false>): Promise<"applied" | "duplicate" | "stale"> {
  const created = new Date(event.created * 1000);
  return forTenant(billingRoute(orgId), "write", async (tx) => {
    await tx.query(`INSERT INTO billing_accounts (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING`, [tx.orgId]);
    const [account] = await tx.query<{ last_event_at: Date | null }>(`SELECT last_event_at FROM billing_accounts WHERE org_id = $1 FOR UPDATE`, [tx.orgId]);
    const seen = await tx.query(`SELECT 1 FROM stripe_events WHERE event_id = $1`, [event.id]);
    if (seen.length > 0) return "duplicate";
    const stale = account?.last_event_at != null && created < account.last_event_at;
    // apply() returns false when it decided to change nothing (a contract
    // plan, another subscription): recorded as "ignored", and the clock of
    // applied events doesn't move, so a stray subscription's events can't
    // make a real one's late events look stale.
    let ignored = false;
    if (!stale) {
      ignored = (await apply(tx)) === false;
      if (!ignored) await tx.query(`UPDATE billing_accounts SET last_event_at = $2 WHERE org_id = $1`, [tx.orgId, created]);
    }
    await tx.query(`INSERT INTO stripe_events (event_id, org_id, type, created_at, outcome) VALUES ($1, $2, $3, $4, $5)`, [
      event.id,
      tx.orgId,
      event.type,
      created,
      stale ? "stale" : ignored ? "ignored" : "applied",
    ]);
    return stale ? "stale" : "applied";
  });
}
