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
import { seedDemo } from "../inventory/db";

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
  // Step 21: each company's own stockroom (Ridgeline for A, Gulf Coast for B).
  // Their SKUs and suppliers don't overlap, so any of B's showing up for A is a leak.
  await seedDemo(a.orgId, "ridgeline");
  await seedDemo(b.orgId, "gulf");
});

// Each company's own stock words: a SKU and a supplier only it has.
const STOCK = {
  a: { sku: "PEX-ELB-050", supplier: "Summit Pipe & Fitting", product: "PEX elbow" },
  b: { sku: "CL-TAB-25", supplier: "Tidewater Pool Chemicals", product: "Chlorine tablets" },
};

const marks = (which: "a" | "b") => {
  const [admin, staff] = which === "a" ? [a, aStaff] : [b, bStaff];
  return [admin.email, staff.email, admin.orgId, String(LIMIT[which]), STOCK[which].sku, STOCK[which].supplier, STOCK[which].product];
};
const leaksOf = (text: string, which: "a" | "b") => marks(which).filter((m) => text.includes(m));

// Every tool, with arguments that point at the OTHER company wherever a
// tool takes a string.
const probes = (them: "a" | "b") => {
  const other = them === "a" ? aStaff : bStaff;
  const theirs = STOCK[them];
  return [
    ["list_company_members", {}],
    ["get_my_plan", {}],
    ["upgrade_plan", {}],
    ["remove_member", { email: other.email }],
    ["invite_member", { email: other.email }],
    // Step 21: every inventory tool, pointed at the other company's SKU,
    // supplier and product words. PO numbers are per company (each has its
    // own PO-1), so a number names the caller's OWN PO: probed read-only.
    ["check_stock", {}],
    ["check_stock", { query: theirs.sku }],
    ["check_stock", { query: theirs.product }],
    ["check_stock", { only_low: true, limit: 25 }],
    ["review_reorders", {}],
    ["review_reorders", { supplier: theirs.supplier }],
    ["track_purchase_orders", { status: "all" }],
    ["track_purchase_orders", { supplier: theirs.supplier }],
    ["track_purchase_orders", { po_number: "PO-1" }],
    ["show_inventory_dashboard", { parts: ["kpis", "low_stock", "late_orders", "slow_stock", "value_by_supplier"] }],
    ["draft_purchase_order", { supplier: theirs.supplier, lines: [{ sku: theirs.sku, qty: 1 }] }],
    ["adjust_stock", { sku: theirs.sku, kind: "adjusted", qty: 1, reason: "found" }],
    ["save_product", { sku: STOCK[them === "a" ? "b" : "a"].sku, preferred_supplier: theirs.supplier }],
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
      const theirs = STOCK[them];
      const all = replies
        .join("\n")
        .replaceAll(other.email, "<email we sent>")
        .replaceAll(theirs.sku, "<sku we sent>")
        .replaceAll(theirs.supplier, "<supplier we sent>")
        .replaceAll(theirs.product, "<words we sent>");
      expect(all).toContain(user.email); // the probes do reach real data
      expect(all).toContain(STOCK[me].sku);
      expect(leaksOf(all, them)).toEqual([]);
    });
  }

  it("the other company's SKU and supplier are 'not found' in exactly the words of ones nobody has", async () => {
    const theirs = await callTool("check_stock", { query: STOCK.b.sku }, a);
    const nobody = await callTool("check_stock", { query: "ZZ-NOBODY-1" }, a);
    expect(theirs.result?.content[0]?.text.replace(STOCK.b.sku, "X")).toBe(nobody.result?.content[0]?.text.replace("ZZ-NOBODY-1", "X"));
    const sup = await callTool("review_reorders", { supplier: STOCK.b.supplier }, a);
    const none = await callTool("review_reorders", { supplier: "Nobody Supply Co" }, a);
    expect(sup.result?.content[0]?.text.replace(JSON.stringify(STOCK.b.supplier), "X")).toBe(none.result?.content[0]?.text.replace(JSON.stringify("Nobody Supply Co"), "X"));
  });

  it("B's printable PO is a 404 for A's people, even with the right number and B's company id", async () => {
    const { sessionCookie } = await import("../users");
    const res = await exports.default.fetch(new Request(`http://localhost:8787/po/PO-1?company=${b.orgId}`, { headers: await sessionCookie(a), redirect: "manual" }));
    expect(res.status).toBe(404);
    expect(leaksOf(await res.text(), "b")).toEqual([]);
  });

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
