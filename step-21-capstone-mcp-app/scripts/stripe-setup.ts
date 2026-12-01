// Step 20: sets up Stockroom's plans in a Stripe TEST account, repeatably.
//
//   npm run stripe:setup
//       Creates (or finds) the Stockroom Inventory product and its monthly
//       prices, found again by fixed lookup keys, so running it twice creates
//       nothing new. Also creates the customer-portal settings (cancel,
//       update card, see invoices), tagged so it never reuses step 20s.
//       Prints the IDs to put in wrangler.jsonc.
//
//   npm run stripe:setup -- --webhook https://<server>/api/stripe/webhook
//       Also creates the webhook endpoint for that server (the four events
//       src/platform/billing/billing.ts handles) if it doesn't exist yet. Stripe shows an
//       endpoint's signing secret only once, when it is created, so in this
//       mode the script prints THAT SECRET ALONE on standard output (all
//       messages go to standard error), for a pipe straight into Wrangler,
//       so it never appears on screen or in a file:
//         npm run -s stripe:setup -- --webhook <url> | npx wrangler secret put STRIPE_WEBHOOK_SECRET
//
// Reads STRIPE_SECRET_KEY from .dev.vars, and refuses anything but a test key.
import Stripe from "stripe";

const key = process.env.STRIPE_SECRET_KEY ?? "";
if (!key.startsWith("sk_test_")) {
  console.error("STRIPE_SECRET_KEY in .dev.vars must be a Stripe TEST secret key (sk_test_...).");
  process.exit(1);
}
const stripe = new Stripe(key);
const log = (line: string) => console.error(line);

// What we sell. Amounts in cents (Stripe's smallest unit). Keep in step with
// src/platform/plans.ts (names and prices shown to people).
// Step 21: one product, "Stockroom Inventory", $79 a month (SPEC.md 7.2).
// Its own lookup key, so it never collides with step 20's Pro and Team
// prices in the same Stripe test account.
const PLANS = [
  { plan: "inventory", name: "Stockroom Inventory", amount: 7900, lookupKey: "stockroom_inventory_monthly", description: "10 people, 10,000 stocked products, 60 imports a month" },
] as const;

const EVENTS: Stripe.WebhookEndpointCreateParams.EnabledEvent[] = [
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
];

async function priceFor(p: (typeof PLANS)[number]): Promise<Stripe.Price> {
  const found = await stripe.prices.list({ lookup_keys: [p.lookupKey], active: true, expand: ["data.product"] });
  if (found.data[0]) {
    log(`found   ${p.name}: ${found.data[0].id}`);
    return found.data[0];
  }
  const product = await stripe.products.create({ name: p.name, description: p.description, metadata: { stockroom_plan: p.plan } });
  const price = await stripe.prices.create({
    product: product.id,
    currency: "usd",
    unit_amount: p.amount,
    recurring: { interval: "month" },
    lookup_key: p.lookupKey,
    metadata: { stockroom_plan: p.plan },
  });
  log(`created ${p.name}: ${price.id}`);
  return price;
}

async function portalFor(prices: Stripe.Price[]): Promise<string> {
  const existing = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
  const ours = existing.data.find((c) => c.metadata?.stockroom === "inventory-plans");
  if (ours) {
    log(`found   portal settings: ${ours.id}`);
    return ours.id;
  }
  const config = await stripe.billingPortal.configurations.create({
    business_profile: { headline: "Stockroom: manage your plan" },
    features: {
      subscription_cancel: { enabled: true, mode: "at_period_end" },
      subscription_update: {
        enabled: true,
        default_allowed_updates: ["price"],
        proration_behavior: "create_prorations",
        products: prices.map((p) => ({ product: typeof p.product === "string" ? p.product : p.product.id, prices: [p.id] })),
      },
      payment_method_update: { enabled: true },
      invoice_history: { enabled: true },
    },
    metadata: { stockroom: "inventory-plans" },
  });
  log(`created portal settings: ${config.id}`);
  return config.id;
}

async function webhookFor(url: string): Promise<string | null> {
  const existing = await stripe.webhookEndpoints.list({ limit: 100 });
  if (existing.data.some((e) => e.url === url)) {
    log(`found   webhook endpoint for ${url} (its secret was shown only when it was created;`);
    log(`        to get a new one, delete the endpoint in the Stripe dashboard and run this again)`);
    return null;
  }
  const endpoint = await stripe.webhookEndpoints.create({ url, enabled_events: EVENTS, description: "Stockroom Inventory plan changes" });
  log(`created webhook endpoint for ${url}`);
  return endpoint.secret ?? null;
}

const webhookArg = process.argv.indexOf("--webhook");
const webhookUrl = webhookArg >= 0 ? process.argv[webhookArg + 1] : undefined;
if (webhookArg >= 0 && !webhookUrl?.startsWith("https://")) {
  log("--webhook needs the server's https://.../api/stripe/webhook URL");
  process.exit(1);
}

const prices = await Promise.all(PLANS.map(priceFor));
const portal = await portalFor(prices);
log("");
log("Put these in wrangler.jsonc (vars, for each environment that uses this Stripe account):");
log(`  "STRIPE_PRICE_INVENTORY": "${prices[0]!.id}",`);
log(`  "STRIPE_PORTAL_CONFIG": "${portal}",`);
if (webhookUrl) {
  const secret = await webhookFor(webhookUrl);
  if (secret) process.stdout.write(secret);
}
