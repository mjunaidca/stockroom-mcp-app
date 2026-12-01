// Test users and real access tokens. A token here is signed by the Worker's
// own Better Auth keys, exactly like one from the OAuth flow, so /mcp checks
// it the same way (signature, issuer, audience, expiry).
import { env } from "cloudflare:workers";
import { auth, membershipsOf } from "../src/platform/auth/auth";
import { ORG_CLAIM } from "../src/platform/auth/options";
import { withTestDb } from "./db";
import type { Plan } from "../src/platform/plans";

export interface TestUser {
  email: string;
  userId: string;
  orgId: string;
  token: string;
}

let counter = 0;

// Signs up a new user (which creates their personal company, with them as
// owner) and returns a token for that company.
//
// Step 21: plans limit people, stocked products and imports (Free: 2 people,
// 100 products, 2 imports a month). Tests from earlier prompts invite many
// people and seed 60 products, so a test company starts on Enterprise unless
// the test asks for another plan (the billing and limit tests ask for Free).
export async function newUser(name = "user", opts: { plan?: Plan } = {}): Promise<TestUser> {
  const email = `${name}-${Date.now()}-${counter++}@example.com`;
  const { user } = await auth.api.signUpEmail({
    body: { email, password: "correct-horse-battery", name },
  });
  const [membership] = await membershipsOf(user.id);
  if (!membership) throw new Error("sign-up did not create a personal company");
  const plan = opts.plan ?? "enterprise";
  if (plan !== "free") {
    await withTestDb((db) => db.query("INSERT INTO billing_accounts (org_id, plan, status) VALUES ($1, $2, 'active')", [membership.organizationId, plan]));
  }
  return { email, userId: user.id, orgId: membership.organizationId, token: await tokenFor(user.id, membership.organizationId) };
}

export async function tokenFor(
  userId: string,
  orgId: string,
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const { token } = await auth.api.signJWT({
    body: {
      payload: {
        iss: `${env.BETTER_AUTH_URL}/api/auth`,
        aud: `${env.BETTER_AUTH_URL}/mcp`,
        sub: userId,
        azp: "https://claude.ai/test-client",
        // Step 16: test users hold every stockroom scope; test/scopes.test.ts
        // narrows it to prove each refusal.
        scope: "openid offline_access stockroom:read stockroom:write stockroom:admin",
        [ORG_CLAIM]: orgId,
        ...overrides,
      },
    },
  });
  return token;
}

// Adds an existing user to another company with a role, the way an accepted
// invitation would (invites themselves come in step 07), and returns a token
// for that company.
export async function joinCompany(user: TestUser, orgId: string, role: "admin" | "member"): Promise<TestUser> {
  await env.DB.prepare(
    `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)`,
  )
    .bind(crypto.randomUUID(), orgId, user.userId, role, new Date().toISOString())
    .run();
  return { email: user.email, userId: user.userId, orgId, token: await tokenFor(user.userId, orgId) };
}

// The password every test user has (see newUser).
export const TEST_PASSWORD = "correct-horse-battery";

// A Better Auth browser session for a test user, as the Cookie header the
// pages would send (for endpoints that need a signed-in person, such as
// accepting an invitation).
export async function sessionCookie(user: Pick<TestUser, "email">): Promise<Headers> {
  const { headers } = await auth.api.signInEmail({ body: { email: user.email, password: TEST_PASSWORD }, returnHeaders: true });
  const cookies = headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return new Headers({ cookie: cookies });
}
