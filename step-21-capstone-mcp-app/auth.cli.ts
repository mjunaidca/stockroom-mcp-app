// Used ONLY by `npm run auth:generate` (the Better Auth CLI, running in Node),
// never deployed. It gives the CLI the same plugins the Worker uses, so the
// generated tables match. The CLI compares the config against a database:
// we hand it an in-memory SQLite (D1 speaks SQLite) with every migration so
// far already applied, so it writes only what is new, as the next migration.
import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { authOptions } from "./src/platform/auth/options";

const database = new DatabaseSync(":memory:");
for (const file of readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort()) {
  database.exec(readFileSync(`migrations/${file}`, "utf8"));
}

export const auth = betterAuth({
  ...authOptions({
    baseURL: "http://localhost:8787",
    membershipsOf: async () => [],
    registerTenant: async () => {},
  }),
  database,
});
