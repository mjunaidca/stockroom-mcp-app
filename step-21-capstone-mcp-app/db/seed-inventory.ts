// Step 21: seeds one of Stockroom Inventory's two demo companies into YOUR
// company, so your signed-in account sees a real stockroom in Claude and ChatGPT.
//
//   npm run db:seed:inventory -- <your-company-id> ridgeline    (database in .env)
//   npm run db:seed:inventory -- <your-company-id> gulf
//
// ridgeline = Ridgeline Supply (plumbing and HVAC), gulf = Gulf Coast Pool
// Supply. Run it once per company, on a company with no inventory yet. Your
// company ID is your organization's "id" in the auth database (D1); db/seed.ts
// shows the wrangler command that finds it by your sign-in email.
import pg from "pg";
import { pickTarget } from "./targets.ts";
import { DEMO_COMPANY_NAMES, seedInventory, type DemoCompany } from "./inventory-demo.ts";

const [orgId, which] = process.argv.slice(2);
if (!orgId || orgId.startsWith("--") || (which !== "ridgeline" && which !== "gulf")) {
  console.error("Usage: npm run db:seed:inventory -- <company-id> ridgeline|gulf");
  process.exit(1);
}
const target = pickTarget(["node", "seed", "--db", "shared"]);
const client = new pg.Client({ connectionString: target.url });
await client.connect();
try {
  const summary = await seedInventory(client, orgId, which as DemoCompany);
  console.log(`[${target.name}] ${orgId} is now ${DEMO_COMPANY_NAMES[which as DemoCompany]}:`, summary);
} finally {
  await client.end();
}
