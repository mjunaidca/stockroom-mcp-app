import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { TEST_APP_URL, TEST_APP_URL_INDUS, TEST_APP_URL_INV, TEST_OWNER_URL, TEST_OWNER_URL_INDUS, TEST_OWNER_URL_INV } from "./test/global-setup.ts";

// Runs the tests inside the real Workers runtime (workerd), not in Node,
// using the same wrangler.jsonc as `wrangler dev` and `wrangler deploy`.
//
// The runtime prints about 13 "uncaught exception" lines that tests cause on
// purpose (a cancelled report, a database kept down, an approval wait that
// runs out). `npm test` runs Vitest through test/run.ts, which hides exactly
// those and fails the run on any other one (step 17).
export default defineConfig(async () => {
  // Read the D1 migrations here (in Node) and hand them to the test setup
  // file, which applies them to the test copy of the auth database.
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        // Step 08: never reach Cloudflare from a test. The AI binding is
        // always remote (there is no local model), so without this every test
        // run would need a wrangler login and the network. Tests use the test
        // embedder (EMBEDDINGS below) and never call env.AI.
        remoteBindings: false,
        miniflare: {
          // Fixed test values, so tests never depend on your .dev.vars.
          bindings: {
            BETTER_AUTH_URL: "http://localhost:8787",
            BETTER_AUTH_SECRET: "test-secret-only-for-vitest-0123456789abcdef",
            // Step 16: the key that seals confirmations (src/platform/confirm.ts).
            CONFIRM_KEY: "test-confirm-key-only-for-vitest-0123456789abcdef",
            // Step 16: seals webhook client secrets (src/sales/webhooks.ts).
            WEBHOOK_SEAL_KEY: "test-webhook-seal-key-only-for-vitest-0123456789",
            // Step 20: Stripe in tests. Never a real key: every Stripe API
            // call in a test is answered by a fake (test/billing-helpers.ts),
            // and webhooks are signed with this made-up endpoint secret.
            STRIPE_SECRET_KEY: "sk_test_only_for_vitest",
            STRIPE_WEBHOOK_SECRET: "whsec_test_only_for_vitest",
            STRIPE_PRICE_PRO: "price_test_pro",
            STRIPE_PRICE_TEAM: "price_test_team",
            TEST_MIGRATIONS: migrations,
            // Step 08: the test embedder (src/sales/embed.ts), so no test calls
            // Workers AI or needs the network.
            EMBEDDINGS: "test",
            // The OWNER's address of the local test sales database (rebuilt
            // by test/global-setup.ts). Only test setup code uses it, to plant
            // data and inspect roles; the Worker never reads it.
            TEST_OWNER_DATABASE_URL: TEST_OWNER_URL,
            // The same for Indus Retail's dedicated test database (step 07).
            TEST_OWNER_DATABASE_URL_INDUS: TEST_OWNER_URL_INDUS,
            // Step 21: Stockroom Inventory's test database (its own fresh
            // migrations), until the sales code is deleted.
            TEST_OWNER_DATABASE_URL_INV: TEST_OWNER_URL_INV,
          },
          // The Worker's HYPERDRIVE binding points at the same test database
          // as the connector role, so every tool call in a test runs under
          // row-level security exactly as it does in production.
          // Step 21: HYPERDRIVE_INVENTORY exists ONLY in tests (not in
          // wrangler.jsonc): the inventory tests route through the real
          // forTenant to the inventory test database while HYPERDRIVE still
          // serves the sales tests. It goes away when sales is deleted.
          hyperdrives: { HYPERDRIVE: TEST_APP_URL, HYPERDRIVE_INDUS: TEST_APP_URL_INDUS, HYPERDRIVE_INVENTORY: TEST_APP_URL_INV },
        },
      }),
    ],
    test: {
      include: ["test/**/*.test.ts"],
      setupFiles: ["./test/apply-migrations.ts"],
      globalSetup: ["./test/global-setup.ts"],
      // The Worker bundles Better Auth, so the first request in a fresh
      // runtime can take a few seconds; 5 s (the default) timed out once.
      testTimeout: 15_000,
      // Step 20: setup hooks that seed two companies in two databases took
      // over 10 s once the whole suite ran at once (each new test company
      // now also gets a plan row).
      hookTimeout: 30_000,
      // Step 17: `npm run coverage`, a report to find untested code, not a
      // gate (no threshold: a target rewards tests that run lines without
      // checking anything). Istanbul is the provider the Workers integration
      // supports. The HTML report lands in coverage/ (git-ignored).
      coverage: {
        provider: "istanbul" as const,
        include: ["src/**/*.ts"],
        reporter: ["text-summary", "text", "html"],
      },
    },
  };
});
