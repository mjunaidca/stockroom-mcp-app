// Step 20: sets a company's plan by hand, as the database owner. For the
// plans Stripe doesn't sell (Enterprise, by contract), for the eval account
// (so 150 eval runs never meet Free's 200 units) and for reviewer accounts.
// Plans Stripe sells change through the webhook in normal use; a hand-set
// paid plan keeps no Stripe subscription.
//
//   npm run db:plan -- <company-id> <free|pro|team|enterprise>        (.env)
//   npm run db:plan:neon -- <company-id> <plan>                        (.env.neon)
//   npm run db:plan:staging -- <company-id> <plan>                     (.env.staging)
//
// Billing lives in the SHARED database for every company (0017_billing.sql),
// so there is no --db option: even Indus Retail's plan is set here.
// The company's meter re-reads the plan within 5 minutes (src/platform/billing/usage.ts).
import pg from "pg";
import { pickTarget } from "./targets.ts";

const [orgId, plan] = process.argv.slice(2);
const PLANS = ["free", "pro", "team", "enterprise"];
if (!orgId || !plan || !PLANS.includes(plan)) {
  console.error(`Usage: npm run db:plan -- <company-id> <${PLANS.join("|")}>`);
  process.exit(1);
}
const target = pickTarget();
if (target.name !== "shared") {
  console.error("Plans live in the shared database; run without --db.");
  process.exit(1);
}
const client = new pg.Client({ connectionString: target.url });
await client.connect();
try {
  await client.query("BEGIN");
  // The owner is held to row-level security too (FORCE): name the company.
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  await client.query(
    `INSERT INTO billing_accounts (org_id, plan, status) VALUES ($1, $2, CASE WHEN $2 = 'free' THEN 'none' ELSE 'active' END)
     ON CONFLICT (org_id) DO UPDATE SET plan = EXCLUDED.plan, status = EXCLUDED.status, updated_at = now()`,
    [orgId, plan],
  );
  await client.query("COMMIT");
  console.log(`[${target.name}] ${orgId}: plan ${plan}`);
} finally {
  await client.end();
}
