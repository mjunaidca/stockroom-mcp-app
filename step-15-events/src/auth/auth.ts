// The Better Auth instance the Worker runs, created once at module level
// (like the MCP handler). `env` from "cloudflare:workers" gives us the D1
// binding and secrets outside a request.
import { env } from "cloudflare:workers";
import { betterAuth } from "better-auth";
import { authOptions, type Membership } from "./options";
import { registerTenant } from "../tenant";

// Every company this user belongs to, oldest membership first.
export async function membershipsOf(userId: string): Promise<Membership[]> {
  const { results } = await env.DB.prepare(
    `SELECT "organizationId", "role" FROM "member" WHERE "userId" = ? ORDER BY "createdAt"`,
  )
    .bind(userId)
    .all<Membership>();
  return results;
}

export const auth = betterAuth({
  ...authOptions({ baseURL: env.BETTER_AUTH_URL, membershipsOf, registerTenant }),
  // Better Auth has a built-in D1 dialect: the binding is the whole setup.
  database: env.DB,
  // Signs session cookies and encrypts stored secrets. Never in git:
  // .dev.vars locally, `wrangler secret put BETTER_AUTH_SECRET` in production.
  secret: env.BETTER_AUTH_SECRET,
});
