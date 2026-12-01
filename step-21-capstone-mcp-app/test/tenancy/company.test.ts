// Prompt 5: a company's settings, its people and its life: list my companies,
// read and change settings (cached per company in KV), invite, accept,
// remove. Admin-only tools refuse members, and nothing crosses companies.
import { env, exports } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auth } from "../../src/platform/auth/auth";
import { callConfirmed, callTool, refillWrites } from "../helpers";
import { seedCompany, setTier, withTestDb } from "../sales-db";
import { joinCompany, newUser, sessionCookie, tokenFor, type TestUser } from "../users";

let admin: TestUser; // admin of company A (shared tier)
let member: TestUser; // a plain member of company A
let other: TestUser; // admin of company B (dedicated tier, Indus's database)

beforeAll(async () => {
  admin = await newUser("co-admin");
  member = await joinCompany(await newUser("co-member"), admin.orgId, "member");
  other = await newUser("co-other");
  await setTier(other.orgId, "dedicated");
  await seedCompany(admin.orgId);
  await seedCompany(other.orgId, "indus");
});

const status = async (user: TestUser) =>
  (
    await exports.default.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${user.token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
    )
  ).status;

// Step 11: these tests make many changes quickly; start each with a full write bucket.
beforeEach(() => refillWrites(admin, member, other));

describe("list_my_companies", () => {
  it("lists every company with the role in each, marks this connection, and holds no IDs", async () => {
    const reply = await callTool("list_my_companies", {}, member);
    const companies = reply.result?.structuredContent?.companies as { name: string; role: string; current: boolean }[];
    expect(companies).toHaveLength(2);
    expect(companies.filter((c) => c.current)).toHaveLength(1);
    expect(companies.find((c) => c.current)?.role).toBe("member");
    expect(companies.find((c) => !c.current)?.role).toBe("admin");
    expect(reply.result?.content[0]?.text).toContain("reconnect");
    expect(JSON.stringify(reply.result)).not.toContain(admin.orgId);
  });
});

describe("company settings", () => {
  it("starts with the defaults, and says so", async () => {
    const reply = await callTool("get_company_settings", {}, member);
    expect(reply.result?.structuredContent).toMatchObject({ currency: "PKR", fiscalYearStartMonth: 7, largeOrderThreshold: null, isDefault: true });
  });

  it("a member can't change them (403), and nothing changes", async () => {
    const reply = await callConfirmed("update_company_settings", { currency: "USD" }, member);
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toContain("Permission denied (403)");
    const after = await callTool("get_company_settings", {}, admin);
    expect(after.result?.structuredContent?.currency).toBe("PKR");
  });

  it("an admin changes them, the cache is cleared, and every member sees the change at once", async () => {
    await callTool("get_company_settings", {}, member); // fills the cache
    expect(await env.SETTINGS_CACHE.get(`org:${admin.orgId}:settings`)).not.toBeNull();
    const reply = await callConfirmed("update_company_settings", { currency: "usd", large_order_threshold: 50_000 }, admin);
    expect(reply.result?.isError).toBeFalsy();
    expect(reply.result?.structuredContent).toMatchObject({ currency: "USD", fiscalYearStartMonth: 7, largeOrderThreshold: 50_000, isDefault: false });
    const seen = await callTool("get_company_settings", {}, member);
    expect(seen.result?.structuredContent).toMatchObject({ currency: "USD", largeOrderThreshold: 50_000 });
  });

  it("null clears the threshold and leaves the other fields alone", async () => {
    const reply = await callConfirmed("update_company_settings", { large_order_threshold: null }, admin);
    expect(reply.result?.structuredContent).toMatchObject({ currency: "USD", largeOrderThreshold: null });
  });

  it("each company has its own settings and its own cache key, in its own database", async () => {
    await callConfirmed("update_company_settings", { fiscal_year_start_month: 1 }, other);
    const mine = await callTool("get_company_settings", {}, admin);
    const theirs = await callTool("get_company_settings", {}, other);
    expect(mine.result?.structuredContent?.fiscalYearStartMonth).toBe(7);
    expect(theirs.result?.structuredContent?.fiscalYearStartMonth).toBe(1);
    const keys = (await env.SETTINGS_CACHE.list()).keys.map((k) => k.name);
    expect(keys).toEqual(expect.arrayContaining([`org:${admin.orgId}:settings`, `org:${other.orgId}:settings`]));
    expect(keys.every((k) => k.startsWith("org:"))).toBe(true);
    // The dedicated company's row is in Indus's database, not the shared one.
    const where = async (db: "shared" | "indus") =>
      withTestDb(async (c) => (await c.query("SELECT 1 FROM company_settings WHERE org_id = $1", [other.orgId])).rowCount, db);
    expect(await where("indus")).toBe(1);
    expect(await where("shared")).toBe(0);
  });

  it("create_order flags a large order by the company's own threshold", async () => {
    await callConfirmed("update_company_settings", { large_order_threshold: 1 }, admin);
    const order = { customer_email: "orders@alnoor-mart.pk", order_date: "2026-11-22", items: [{ sku: "TEA-GRN-25", quantity: 1 }], allow_duplicate: true };
    const flagged = await callTool("create_order", order, member);
    expect(flagged.result?.structuredContent?.large_order).toBe(true);
    const notFlagged = await callTool("create_order", order, other);
    expect(notFlagged.result?.structuredContent?.large_order).toBe(false);
    await callConfirmed("update_company_settings", { large_order_threshold: null }, admin);
  });
});

describe("invite, accept, remove", () => {
  it("a member can't invite or remove anyone (403)", async () => {
    for (const [tool, args] of [
      ["invite_member", { email: "x@example.com" }],
      ["remove_member", { email: admin.email }],
    ] as const) {
      const reply = await callTool(tool, args, member);
      expect(reply.result?.isError, tool).toBe(true);
      expect(reply.result?.content[0]?.text, tool).toContain("Permission denied (403)");
    }
  });

  it("an admin invites someone, they accept with that email, and they can connect to the company", async () => {
    const newcomer = await newUser("co-newcomer");
    const reply = await callTool("invite_member", { email: newcomer.email.toUpperCase(), role: "member" }, admin);
    expect(reply.result?.isError).toBeFalsy();
    const acceptUrl = new URL(reply.result?.structuredContent?.acceptUrl as string);
    expect(acceptUrl.pathname).toBe("/accept-invitation");

    // Before accepting, a token for that company is refused.
    expect(await status({ ...newcomer, orgId: admin.orgId, token: await tokenFor(newcomer.userId, admin.orgId) })).toBe(403);

    await auth.api.acceptInvitation({ body: { invitationId: acceptUrl.searchParams.get("id")! }, headers: await sessionCookie(newcomer) });
    const joined = { ...newcomer, orgId: admin.orgId, token: await tokenFor(newcomer.userId, admin.orgId) };
    expect(await status(joined)).toBe(200);
    const companies = (await callTool("list_my_companies", {}, joined)).result?.structuredContent?.companies as { role: string; current: boolean }[];
    expect(companies.find((c) => c.current)?.role).toBe("member");
  });

  it("someone signed in with a different email can't accept the invitation", async () => {
    const reply = await callTool("invite_member", { email: "intended@example.com" }, admin);
    const id = new URL(reply.result?.structuredContent?.acceptUrl as string).searchParams.get("id")!;
    const stranger = await newUser("co-stranger");
    await expect(auth.api.acceptInvitation({ body: { invitationId: id }, headers: await sessionCookie(stranger) })).rejects.toThrow();
    expect(await status({ ...stranger, orgId: admin.orgId, token: await tokenFor(stranger.userId, admin.orgId) })).toBe(403);
  });

  it("inviting the same email again replaces the old link", async () => {
    const first = await callTool("invite_member", { email: "twice@example.com" }, admin);
    const second = await callTool("invite_member", { email: "twice@example.com" }, admin);
    expect(first.result?.structuredContent?.replacedPending).toBe(false);
    expect(second.result?.structuredContent?.replacedPending).toBe(true);
  });

  it("inviting an existing member is refused", async () => {
    const reply = await callTool("invite_member", { email: member.email }, admin);
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toContain("already a member");
  });

  it("an admin can't remove the company's only admin", async () => {
    const reply = await callConfirmed("remove_member", { email: admin.email }, admin);
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toContain("only admin");
  });

  it("a removed member loses access on their very next call, with the same token", async () => {
    const leaving = await joinCompany(await newUser("co-leaving"), admin.orgId, "member");
    expect(await status(leaving)).toBe(200);
    const reply = await callConfirmed("remove_member", { email: leaving.email }, admin);
    expect(reply.result?.isError).toBeFalsy();
    expect(await status(leaving)).toBe(403);
  });

  it("an admin can't remove someone from another company", async () => {
    const reply = await callConfirmed("remove_member", { email: other.email }, admin);
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toContain("not a member of this company");
    expect(await status(other)).toBe(200);
  });
});
