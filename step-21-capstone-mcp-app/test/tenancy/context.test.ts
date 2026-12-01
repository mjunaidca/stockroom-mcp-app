// Prompt 3: one tenant context per request. Every test here acts as one
// company and tries to get more than its token allows. Each must fail.
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { auth } from "../../src/platform/auth/auth";
import { callTool, rpc } from "../helpers";
import { seedCompany } from "../sales-db";
import { joinCompany, newUser, type TestUser } from "../users";

let ayesha: TestUser; // admin of a company with sales data
let chen: TestUser; // admin of another company, no data

beforeAll(async () => {
  ayesha = await newUser("ctx-ayesha");
  chen = await newUser("ctx-chen");
  await seedCompany(ayesha.orgId);
});

// /mcp's raw answer, for the cases where the request never reaches a tool.
const rawCall = (user: TestUser) =>
  exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${user.token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
  );

const tierOf = (orgId: string) =>
  env.DB.prepare(`SELECT "tier", "hyperdrive_binding" AS binding FROM "tenant" WHERE "org_id" = ?`)
    .bind(orgId)
    .first<{ tier: string; binding: string | null }>();

describe("the company comes only from the token", () => {
  it("no tool's input schema has a company, user or tenant field", async () => {
    const reply = await rpc<{ tools: { name: string; inputSchema: { properties?: Record<string, unknown> } }[] }>("tools/list", {}, ayesha);
    // Only the field names count (a tool may be ABOUT the company, such as
    // get_company_settings, as long as it never takes one as input).
    const fields = reply.result!.tools.flatMap((t) => Object.keys(t.inputSchema.properties ?? {}).map((f) => ({ tool: t.name, f })));
    expect(fields.length).toBeGreaterThan(0);
    expect(fields.filter(({ f }) => /org|tenant|company|user_?id|member_?id|account/i.test(f))).toEqual([]);
  });

  it("a tool argument naming another company is ignored: Chen still sees only Chen's (empty) data", async () => {
    const reply = await callTool(
      "answer_business_question",
      { question: "repeat_customers", limit: 50, org_id: ayesha.orgId, orgId: ayesha.orgId, company: ayesha.orgId },
      chen,
    );
    expect(reply.result?.isError).toBeFalsy();
    expect(reply.result?.structuredContent?.rows).toEqual([]);
  });

  it("a token for a company the user doesn't belong to is refused (403)", async () => {
    // A correctly signed token, but for Ayesha's company: Chen never joined it.
    const forged: TestUser = { ...chen, orgId: ayesha.orgId, token: await (await import("../users")).tokenFor(chen.userId, ayesha.orgId) };
    const response = await rawCall(forged);
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("no longer a member");
  });
});

describe("membership and role are checked on every request", () => {
  it("a removed member's token stops working on the next call", async () => {
    const bilal = await joinCompany(await newUser("ctx-bilal"), ayesha.orgId, "member");
    expect((await rawCall(bilal)).status).toBe(200);
    await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?`).bind(bilal.userId, ayesha.orgId).run();
    expect((await rawCall(bilal)).status).toBe(403);
  });

  it("a demoted admin is refused an admin tool on the next call, with the same token", async () => {
    const dana = await joinCompany(await newUser("ctx-dana"), ayesha.orgId, "admin");
    expect((await callTool("list_company_members", {}, dana)).result?.isError).toBeFalsy();
    await env.DB.prepare(`UPDATE "member" SET "role" = 'member' WHERE "userId" = ? AND "organizationId" = ?`)
      .bind(dana.userId, ayesha.orgId)
      .run();
    const reply = await callTool("list_company_members", {}, dana);
    expect(reply.result?.isError).toBe(true);
    expect(reply.result?.content[0]?.text).toContain("Permission denied (403)");
    // ...but a member still reads the company's sales: membership decides
    // which data, the role decides what they may do with it.
    const sales = await callTool("answer_business_question", { question: "repeat_customers" }, dana);
    expect((sales.result?.structuredContent?.rows as unknown[]).length).toBeGreaterThan(0);
  });
});

describe("the tenant registry", () => {
  it("a sign-up's personal company is registered on the shared tier", async () => {
    expect(await tierOf(ayesha.orgId)).toEqual({ tier: "shared", binding: null });
  });

  it("a company created through the organization API is registered too", async () => {
    const org = await auth.api.createOrganization({ body: { name: "Created Co", slug: `created-${Date.now()}`, userId: chen.userId } });
    expect(await tierOf(org!.id)).toEqual({ tier: "shared", binding: null });
  });

  it("a company missing from the registry is refused, never treated as shared", async () => {
    const lost = await newUser("ctx-lost");
    await env.DB.prepare(`DELETE FROM "tenant" WHERE "org_id" = ?`).bind(lost.orgId).run();
    const response = await rawCall(lost);
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("not set up on this server");
  });

  it("the registry refuses a dedicated company without a binding, or a shared one with one", async () => {
    const odd = await newUser("ctx-odd");
    const set = (tier: string, binding: string | null) =>
      env.DB.prepare(`UPDATE "tenant" SET "tier" = ?, "hyperdrive_binding" = ? WHERE "org_id" = ?`).bind(tier, binding, odd.orgId).run();
    await expect(set("dedicated", null)).rejects.toThrow(/CHECK/);
    await expect(set("shared", "HYPERDRIVE_X")).rejects.toThrow(/CHECK/);
    await expect(set("dedicated", "postgres://user:pw@host/db")).rejects.toThrow(/CHECK/);
  });
});
