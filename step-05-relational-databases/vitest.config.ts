import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { userInfo } from "node:os";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), not in Node,
// using the same wrangler.jsonc as `wrangler dev` and `wrangler deploy`.
export default defineConfig(async () => {
  // Read the D1 migrations here (in Node) and hand them to the test setup
  // file, which applies them to the test copy of the auth database.
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          // Fixed test values, so tests never depend on your .dev.vars.
          bindings: {
            BETTER_AUTH_URL: "http://localhost:8787",
            BETTER_AUTH_SECRET: "test-secret-only-for-vitest-0123456789abcdef",
            TEST_MIGRATIONS: migrations,
            // The local test sales database, rebuilt by test/global-setup.ts.
            // The Workers runtime has no default user, so it is named here.
            DATABASE_URL:
              process.env.TEST_DATABASE_URL ?? `postgres://${userInfo().username}@localhost:5432/stockroom_test`,
          },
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
