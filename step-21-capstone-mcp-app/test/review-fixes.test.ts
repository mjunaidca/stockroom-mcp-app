// Fixes from the review of steps 01 to 20 (REVIEW-TRACKING.md, section 2),
// kept where the code they pin is still here (Step 21: the sales-only ones
// went with the sales code). Each test names the step whose bug it pins.
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { callTool } from "./helpers";
import { joinCompany, newUser, sessionCookie } from "./users";
import { removeMember } from "../src/platform/company";
import { databaseUnavailable } from "../src/platform/server";
import { currentTenant } from "../src/platform/tenant";
import { canonical } from "../src/platform/confirm";

describe("confirmations cover nested arguments (since step 16)", () => {
  it("the canonical form keeps every nested key and sorts keys at every level", () => {
    expect(canonical({ b: 1, a: { d: [{ y: 2, x: 1 }], c: "z" } })).toBe('{"a":{"c":"z","d":[{"x":1,"y":2}]},"b":1}');
    expect(canonical({ items: [{ sku: "A", quantity: 1 }] })).not.toBe(canonical({ items: [{ sku: "A", quantity: 9 }] }));
  });

});

describe("invitations come only from invite_member (since step 04)", () => {
  it("Better Auth's own invite route is closed, even for a signed-in admin of the company", async () => {
    const admin = await newUser("invite-route");
    const headers = await sessionCookie(admin);
    headers.set("content-type", "application/json");
    headers.set("origin", new URL(env.BETTER_AUTH_URL).origin);
    await exports.default.fetch(new Request(`${env.BETTER_AUTH_URL}/api/auth/organization/set-active`, { method: "POST", headers, body: JSON.stringify({ organizationId: admin.orgId }) }));
    const res = await exports.default.fetch(
      new Request(`${env.BETTER_AUTH_URL}/api/auth/organization/invite-member`, { method: "POST", headers, body: JSON.stringify({ email: "someone@example.com", role: "member" }) }),
    );
    expect(res.status).toBe(404);
  });

  it("the tool still invites (admin only), and the invited email is the only one that can accept", async () => {
    const admin = await newUser("invite-tool");
    const reply = await callTool("invite_member", { email: "new.person@example.com", role: "member" }, admin);
    const acceptUrl = (reply.result!.structuredContent as { acceptUrl: string }).acceptUrl;
    const invitationId = new URL(acceptUrl).searchParams.get("id")!;
    const stranger = await newUser("not-invited");
    const headers = await sessionCookie(stranger);
    headers.set("content-type", "application/json");
    headers.set("origin", new URL(env.BETTER_AUTH_URL).origin);
    const res = await exports.default.fetch(new Request(`${env.BETTER_AUTH_URL}/api/auth/organization/accept-invitation`, { method: "POST", headers, body: JSON.stringify({ invitationId }) }));
    expect(res.ok).toBe(false);
  });
});

describe("two admins removing each other can't leave no admin (since step 07)", () => {
  it("at the same moment, exactly one removal succeeds and one admin remains", async () => {
    // Step 21: a creator is now the owner, who can't be removed at all, so
    // the race only matters in a company with admins and no owner (one made
    // before owners existed). Build that company.
    const a = await newUser("admin-a");
    await env.DB.prepare(`UPDATE "member" SET "role" = 'admin' WHERE "organizationId" = ? AND "userId" = ?`).bind(a.orgId, a.userId).run();
    const b = await joinCompany(await newUser("admin-b"), a.orgId, "admin");
    const ctxA = await currentTenant(a.orgId, a.userId, "t1");
    const ctxB = await currentTenant(b.orgId, b.userId, "t2");
    if (!ctxA.ok || !ctxB.ok) throw new Error("setup");
    const results = await Promise.all([removeMember(ctxA.ctx, b.email), removeMember(ctxB.ctx, a.email)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const admins = await env.DB.prepare(`SELECT count(*) AS n FROM "member" WHERE "organizationId" = ? AND ',' || "role" || ',' LIKE '%,admin,%'`).bind(a.orgId).first<{ n: number }>();
    expect(admins!.n).toBe(1);
  });
});

describe("database errors say whether a retry can help (since step 06)", () => {
  const ctx = { orgId: "o", userId: "u", role: "member" as const, tier: "shared" as const, requestId: "r" };
  const textFor = (code: string) => databaseUnavailable("t", ctx, Object.assign(new Error("x"), { code })).content[0]!.text;
  it("a constraint violation (23xxx) or a bad value (22xxx) says to change the input, not to retry", () => {
    expect(textFor("23505")).toMatch(/Retrying the same call will fail/);
    expect(textFor("22008")).toMatch(/correct the value/);
  });
  it("a connection problem or a timeout still says to try again", () => {
    expect(textFor("08006")).toMatch(/Try the same call again/);
    expect(textFor("57014")).toMatch(/Try the same call again/);
  });
});
