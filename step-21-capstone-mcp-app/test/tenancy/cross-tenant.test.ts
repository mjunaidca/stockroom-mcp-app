// Prompt 7: the cross-tenant suite, through /mcp. (Step 21: rebuilt after
// the sales tools were removed; the inventory tables' own cross-tenant proof
// is test/inventory/cross-tenant.test.ts and test/inventory/data-matrix.test.ts,
// and each inventory tool joins the probes below as it is built.)
//
// Two companies, A and B, each with its own people, settings and plan.
// Acting as A, every test tries to reach B (and B tries to reach A) through
// every tool and resource, by guessing identifiers, using a token for a
// company A doesn't belong to, and after removal. Every attempt must fail.
// Each company carries unique markers (its members' emails, its settings) so
// any leak shows up in a plain string search.
import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { widgets } from "../../src/inventory/widgets";
import { callConfirmed, callTool, rpc } from "../helpers";
import { joinCompany, newUser, tokenFor, type TestUser } from "../users";

let a: TestUser;
let b: TestUser;
let aStaff: TestUser;
let bStaff: TestUser;

// Approval limits nobody would pick by accident, so a leak is easy to spot.
const LIMIT = { a: 1111.11, b: 2222.22 };

beforeAll(async () => {
  a = await newUser("x-alpha");
  b = await newUser("x-bravo");
  aStaff = await joinCompany(await newUser("x-alpha-staff"), a.orgId, "member");
  bStaff = await joinCompany(await newUser("x-bravo-staff"), b.orgId, "member");
  expect((await callConfirmed("update_company_settings", { approval_limit: LIMIT.a }, a)).result?.isError).toBeFalsy();
  expect((await callConfirmed("update_company_settings", { approval_limit: LIMIT.b }, b)).result?.isError).toBeFalsy();
});

const marks = (which: "a" | "b") => {
  const [admin, staff] = which === "a" ? [a, aStaff] : [b, bStaff];
  return [admin.email, staff.email, admin.orgId, String(LIMIT[which])];
};
const leaksOf = (text: string, which: "a" | "b") => marks(which).filter((m) => text.includes(m));

// Every tool, with arguments that point at the OTHER company wherever a
// tool takes a string.
const probes = (them: "a" | "b") => {
  const other = them === "a" ? aStaff : bStaff;
  return [
    ["list_company_members", {}],
    ["get_my_plan", {}],
    ["upgrade_plan", {}],
    ["remove_member", { email: other.email }],
    ["invite_member", { email: other.email }],
  ] as const;
};

describe("every tool, from both sides", () => {
  for (const [me, them] of [
    ["a", "b"],
    ["b", "a"],
  ] as const) {
    it(`${me === "a" ? "A" : "B"} sees its own people and nothing of the other company's`, async () => {
      const user = me === "a" ? a : b;
      const other = them === "a" ? aStaff : bStaff;
      const replies: string[] = [];
      for (const [tool, args] of probes(them)) {
        replies.push(JSON.stringify((await callTool(tool, args as Record<string, unknown>, user)).result));
      }
      // The probes themselves send the other company's staff email, and a
      // tool may repeat it back ("not a member of this company"), so take it
      // out first: what must never appear is anything we did NOT send.
      const all = replies.join("\n").replaceAll(other.email, "<email we sent>");
      expect(all).toContain(user.email); // the probes do reach real data
      expect(leaksOf(all, them)).toEqual([]);
    });
  }

  it("removing the other company's member says 'not a member of this company', and they stay", async () => {
    const reply = await callConfirmed("remove_member", { email: bStaff.email }, a);
    expect(reply.result?.content[0]?.text).toContain("not a member of this company");
    expect((await callTool("get_my_plan", {}, bStaff)).result?.isError).toBeFalsy();
  });

  it("each company's settings change only its own row", async () => {
    const saved = await callConfirmed("update_company_settings", { approval_limit: 3333 }, a);
    expect(saved.result?.structuredContent).toMatchObject({ approvalLimit: 3333 });
    const theirs = await callConfirmed("update_company_settings", { adjust_limit_units: 7 }, b);
    expect(theirs.result?.structuredContent).toMatchObject({ approvalLimit: LIMIT.b, adjustLimitUnits: 7 });
  });
});

describe("resources and prompts", () => {
  it("only the widget pages exist, the same for every company, and a guessed URI is refused", async () => {
    const prompts = await rpc<{ prompts: unknown[] }>("prompts/list", {}, a);
    expect(prompts.result?.prompts ?? []).toEqual([]);
    const listFor = async (user: TestUser) =>
      ((await rpc<{ resources: { uri: string }[] }>("resources/list", {}, user)).result?.resources ?? []).map((r) => r.uri).sort();
    const aSees = await listFor(a);
    expect(aSees).toEqual(widgets.map((w) => w.uri).sort());
    expect(await listFor(b)).toEqual(aSees);
    for (const uri of aSees) {
      const reply = await rpc("resources/read", { uri }, a);
      expect(leaksOf(JSON.stringify(reply), "b"), uri).toEqual([]);
    }
    for (const uri of [`org:${b.orgId}:settings`, `stockroom://po/PO-1?company=${b.orgId}`, "ui://stockroom/stock-table.html"]) {
      const reply = await rpc("resources/read", { uri }, a);
      expect(reply.error, uri).toBeDefined();
      // The SDK's "not found" error repeats the URI the caller sent: that is
      // a's own input echoed back, not b's data.
      expect(leaksOf(JSON.stringify(reply).replaceAll(uri, ""), "b")).toEqual([]);
    }
  });
});

describe("tokens and membership", () => {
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

  it("switching to a company A doesn't belong to, with a correctly signed token, is refused", async () => {
    expect(await status({ ...a, orgId: b.orgId, token: await tokenFor(a.userId, b.orgId) })).toBe(403);
  });

  it("a token whose company claim is missing or not a string is refused", async () => {
    expect(await status({ ...a, token: await tokenFor(a.userId, a.orgId, { org_id: undefined }) })).toBe(403);
    expect(await status({ ...a, token: await tokenFor(a.userId, a.orgId, { org_id: [b.orgId] }) })).toBe(403);
  });

  it("after removal from B, a former member's token is refused on the next call", async () => {
    const temp = await joinCompany(await newUser("x-temp"), b.orgId, "member");
    expect(await status(temp)).toBe(200);
    await callConfirmed("remove_member", { email: temp.email }, b);
    expect(await status(temp)).toBe(403);
  });
});
