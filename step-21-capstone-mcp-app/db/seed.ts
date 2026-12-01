// Copies the demo company's sample sales into YOUR company, so your signed-in
// account sees data in Claude and ChatGPT.
//
//   npm run db:seed -- <your-company-id>         (database in .env)
//   npm run db:seed:neon -- <your-company-id>    (database in .env.neon)
//
// Your company ID is the "id" of your company in the auth database (D1).
// Find it by your sign-in email (use --local instead of --remote for npm run dev):
//   npx wrangler d1 execute stockroom-inventory-auth --remote --command "SELECT o.id, o.name FROM organization o JOIN member m ON m.organizationId = o.id JOIN user u ON u.id = m.userId WHERE u.email = 'you@example.com'"
import pg from "pg";
import { pickTarget } from "./targets.ts";
import { copyDemoInto } from "./demo.ts";

// Seed into the database the company LIVES in: the shared one by default,
// `--db indus` for Indus Retail's own database.
const orgId = process.argv[2];
if (!orgId || orgId.startsWith("--")) {
  console.error("Give the company ID to copy the demo data into: npm run db:seed -- <company-id> [--db indus]");
  process.exit(1);
}
const target = pickTarget();
const client = new pg.Client({ connectionString: target.url });
await client.connect();
try {
  console.log(`[${target.name}] ${orgId}: ${await copyDemoInto(client, orgId)}`);
} finally {
  await client.end();
}
