// Prompt 5 (Step 21: rebuilt for Stockroom Inventory's settings): a
// company's settings and people: change settings, invite, accept, remove.
// Admin-only tools refuse members, and nothing crosses companies.
import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { auth } from "../../src/platform/auth/auth";
import { callConfirmed, callTool } from "../helpers";
import { withTestDb } from "../db";
import { joinCompany, newUser, sessionCookie, tokenFor, type TestUser } from "../users";

let admin: TestUser; // admin of company A
let member: TestUser; // a plain member of company A
let other: TestUser; // admin of company B

beforeAll(async () => {
  admin = await newUser("co-admin");
  member = await joinCompany(await newUser("co-member"), admin.orgId, "member");
  other = await newUser("co-other");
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

const settingsRow = (orgId: string) =>
  withTestDb(async (db) => (await db.query("SELECT approval_limit::float8 AS approval_limit, adjust_limit_pct FROM company_settings WHERE org_id = $1", [orgId])).rows[0] ?? null);

describe("company settings", () => {
  it("a member can't change them (403), and nothing changes", async () => {
    const reply = await callConfirmed("update_company_settings", { approval_limit: 100 }, member);
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toContain("Permission denied (403)");
    expect(await settingsRow(admin.orgId)).toBeNull();
  });

  it("an admin's first change keeps the spec's defaults for every field not given", async () => {
    const reply = await callConfirmed("update_company_settings", { approval_limit: 5000 }, admin);
    expect(reply.result?.isError).toBeFalsy();
    expect(reply.result?.structuredContent).toMatchObject({
      approvalLimit: 5000,
      adjustLimitValue: 500,
      adjustLimitPct: 20,
      adjustLimitUnits: 5,
      currency: "USD",
      fiscalYearStartMonth: 1,
      isDefault: false,
    });
  });

  it("a later change leaves the other fields alone", async () => {
    const reply = await callConfirmed("update_company_settings", { adjust_limit_pct: 10, currency: "cad" }, admin);
    expect(reply.result?.structuredContent).toMatchObject({ approvalLimit: 5000, adjustLimitPct: 10, currency: "CAD" });
  });

  it("nothing to change is a plain error, and out-of-range values never reach the tool", async () => {
    expect((await callTool("update_company_settings", {}, admin)).result?.content[0]?.text).toMatch(/^Nothing to change/);
    const bad = await callTool("update_company_settings", { adjust_limit_pct: 150 }, admin);
    expect(bad.error !== undefined || bad.result?.isError === true).toBe(true);
  });

  it("each company has its own settings row", async () => {
    await callConfirmed("update_company_settings", { approval_limit: 750 }, other);
    expect(await settingsRow(admin.orgId)).toMatchObject({ approval_limit: 5000 });
    expect(await settingsRow(other.orgId)).toMatchObject({ approval_limit: 750 });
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
    // Joined as a member: an admin tool is refused by the role check.
    expect((await callTool("list_company_members", {}, joined)).result?.content[0]?.text).toContain("Permission denied (403)");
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

  it("nobody removes the company's owner with the tool (SPEC.md 2: admins remove members, not owners)", async () => {
    const reply = await callConfirmed("remove_member", { email: admin.email }, admin);
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toContain("is an owner of this company");
    const second = await joinCompany(await newUser("co-second-admin"), admin.orgId, "admin");
    const byAdmin = await callConfirmed("remove_member", { email: admin.email }, second);
    expect(byAdmin.result?.content[0]?.text).toContain("is an owner of this company");
    expect(await status(admin)).toBe(200);
  });

  it("the creator of a company is its owner; only the owner changes settings, an admin is refused", async () => {
    const second = await joinCompany(await newUser("co-settings-admin"), admin.orgId, "admin");
    const refused = await callConfirmed("update_company_settings", { approval_limit: 1 }, second);
    expect(refused.result?.content[0]?.text).toBe("Permission denied (403): only the company's owner can change company settings, and your role in this company is admin. Ask the owner of your company.");
    const members = (await callTool("list_company_members", {}, admin)).result?.structuredContent?.members as { email: string; role: string }[];
    expect(members.find((m) => m.email === admin.email)?.role).toBe("owner");
  });

  it("the last admin besides the owner can still be removed: the owner remains", async () => {
    const lastAdmin = await joinCompany(await newUser("co-last-admin"), other.orgId, "admin");
    expect((await callConfirmed("remove_member", { email: lastAdmin.email }, other)).result?.isError).toBeFalsy();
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
