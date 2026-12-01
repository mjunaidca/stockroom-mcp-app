import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { TEST_APP_URL, TEST_APP_URL_INDUS, TEST_OWNER_URL, TEST_OWNER_URL_INDUS } from "./test/global-setup";

// Runs the tests inside the real Workers runtime (workerd), not in Node,
// using the same wrangler.jsonc as `wrangler dev` and `wrangler deploy`.
//
// A passing run still prints about 12 "uncaught exception" lines from the
// runtime itself. Each is a test doing something on purpose: cancelling a
// report run ("User called terminate"), a database that stays down until the
// run fails ("Neon is down"), and an approval wait that runs out
// (WorkflowTimeoutError). A refusal (a removed or demoted person) is no
// longer one of them: it ends the run normally (src/sales-report.ts).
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
            // Step 16: the key that seals confirmations (src/confirm.ts).
            CONFIRM_KEY: "test-confirm-key-only-for-vitest-0123456789abcdef",
            // Step 16: seals webhook client secrets (src/webhooks.ts).
            WEBHOOK_SEAL_KEY: "test-webhook-seal-key-only-for-vitest-0123456789",
            TEST_MIGRATIONS: migrations,
            // Step 08: the test embedder (src/embed.ts), so no test calls
            // Workers AI or needs the network.
            EMBEDDINGS: "test",
            // The OWNER's address of the local test sales database (rebuilt
            // by test/global-setup.ts). Only test setup code uses it, to plant
            // data and inspect roles; the Worker never reads it.
            TEST_OWNER_DATABASE_URL: TEST_OWNER_URL,
            // The same for Indus Retail's dedicated test database (step 07).
            TEST_OWNER_DATABASE_URL_INDUS: TEST_OWNER_URL_INDUS,
          },
          // The Worker's HYPERDRIVE binding points at the same test database
          // as the connector role, so every tool call in a test runs under
          // row-level security exactly as it does in production.
          hyperdrives: { HYPERDRIVE: TEST_APP_URL, HYPERDRIVE_INDUS: TEST_APP_URL_INDUS },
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
    },
  };
});
