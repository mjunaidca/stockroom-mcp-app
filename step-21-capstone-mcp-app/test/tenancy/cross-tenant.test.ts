// Prompt 7: the cross-tenant suite. Two companies on different tiers:
//   A, "Alpha", a small distributor on the SHARED tier (shared database)
//   B, "Indus", the enterprise company on the DEDICATED tier (its own database)
// Acting as A, every test tries to reach B (and B tries to reach A) through
// every tool, resource and prompt, by guessing identifiers, replaying B's
// cursor, reading B's cache key, removing the WHERE clause from the SQL,
// using a token for a company A doesn't belong to, and after removal.
// Every attempt must fail. Each company carries a unique marker (a customer,
// an email and an order number) so any leak shows up in a plain string search.
import { env, exports } from "cloudflare:workers";
import { widgets } from "../../src/sales/widgets";
import { Client } from "pg";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { callConfirmed, callTool, modernRpc, rpc } from "../helpers";
import { loadPolicies, seedCompany, setTier, withTestDb, type TestDb } from "../sales-db";
import { joinCompany, newUser, tokenFor, type TestUser } from "../users";

let a: TestUser;
let b: TestUser;

const MARK = { a: "Alpha Only Traders", b: "Indus Only Traders" };
const EMAIL = { a: "buyer@alpha-only.pk", b: "buyer@indus-only.pk" };
const ORDER = { a: "SO-7001", b: "SO-7002" };

async function plant(company: TestUser, which: "a" | "b", db: TestDb) {
  await withTestDb(async (c) => {
    const { rows } = await c.query<{ customer_id: number }>(
      "INSERT INTO customers (org_id, email, name, city) VALUES ($1, $2, $3, 'Lahore') RETURNING customer_id",
      [company.orgId, EMAIL[which], MARK[which]],
    );
    const { rows: [order] } = await c.query<{ order_id: number }>(
      "INSERT INTO orders (org_id, order_number, customer_id, order_date) VALUES ($1, $2, $3, '2026-11-03') RETURNING order_id",
      [company.orgId, ORDER[which], rows[0]!.customer_id],
    );
    // Big enough to be each company's best customer.
    await c.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, $2, product_id, 6000, list_price FROM products WHERE org_id = $1 AND sku = 'SAF-10'`,
      [company.orgId, order!.order_id],
    );
  }, db);
}

// Everything a reply could carry, as one string to search for B's marks.
const leaksOf = (text: string, which: "a" | "b", company: TestUser) =>
  [MARK[which], EMAIL[which], ORDER[which], company.orgId].filter((mark) => text.includes(mark));

beforeAll(async () => {
  a = await newUser("x-alpha");
  b = await newUser("x-indus");
  await setTier(b.orgId, "dedicated");
  await seedCompany(a.orgId, "shared");
  await seedCompany(b.orgId, "indus");
  await plant(a, "a", "shared");
  await plant(b, "b", "indus");
  // A stray copy of A inside Indus's database (a bad restore, a routing bug):
  // even then, B must never see it.
  await seedCompany(a.orgId, "indus");
  await plant(a, "a", "indus");
  // Step 08: each company's own policies, in its own database, plus a stray
  // copy of Alpha's policies inside Indus's database (same reason as above).
  await loadPolicies(a.orgId, "alpha", "shared");
  await loadPolicies(b.orgId, "indus", "indus");
  await loadPolicies(a.orgId, "alpha", "indus");
  // Each company saves settings, so the caches hold something worth stealing.
  await callConfirmed("update_company_settings", { currency: "USD" }, a);
  await callConfirmed("update_company_settings", { currency: "EUR", large_order_threshold: 12345 }, b);
  // Step 10: each company's playbook names its own marker customer and
  // order, so its skill and get_company_playbook are worth stealing too.
  for (const [user, which] of [[a, "a"], [b, "b"]] as const) {
    const saved = await callConfirmed(
      "update_company_playbook",
      { monthly_revenue_target: which === "a" ? 1111111 : 2222222, sections: [{ title: "Key accounts", items: [`${MARK[which]}: review ${ORDER[which]} first`] }] },
      user,
    );
    expect(saved.result?.isError).toBeFalsy();
  }
  // A stray copy of Alpha's playbook inside Indus's database (same reason as
  // the stray orders above): B must still see only its own.
  await withTestDb(
    (c) =>
      c.query(`INSERT INTO company_playbook (org_id, sections, updated_by) VALUES ($1, $2::jsonb, 'stray')`, [
        a.orgId,
        JSON.stringify([{ title: "Key accounts", items: [`${MARK.a}: review ${ORDER.a} first`] }]),
      ]),
    "indus",
  );
});

// Every tool with arguments that point at the OTHER company wherever a tool
// takes a string: its customer, its email, its order number as a filter.
const probes = (them: "a" | "b") =>
  [
    ["describe_schema", { include_staging: true }],
    ["answer_business_question", { question: "repeat_customers", limit: 50 }],
    ["answer_business_question", { question: "revenue_by_city", limit: 50 }],
    ["compare_designs", { comparison: "customer_details" }],
    ["compare_designs", { comparison: "revenue_by_product" }],
    ["list_orders", { limit: 50 }],
    ["list_orders", { customer: MARK[them], limit: 50 }],
    ["list_orders", { customer: EMAIL[them], limit: 50 }],
    ["get_sales_summary", { group_by: "customer", limit: 50 }],
    ["create_order", { customer_email: EMAIL[them], order_date: "2026-11-23", items: [{ sku: "SAF-10", quantity: 1 }] }],
    ["list_company_members", {}],
    ["list_my_companies", {}],
    ["get_company_settings", {}],
    ["get_company_playbook", {}],
    ["remove_member", { email: "nobody@example.com" }],
  ] as const;

describe("every tool, from both sides", () => {
  for (const [me, them] of [
    ["a", "b"],
    ["b", "a"],
  ] as const) {
    it(`${me === "a" ? "Alpha (shared)" : "Indus (dedicated)"} sees its own marker and nothing of the other company's`, async () => {
      const user = me === "a" ? a : b;
      const other = them === "a" ? a : b;
      const replies: string[] = [];
      for (const [tool, args] of probes(them)) {
        replies.push(JSON.stringify((await callTool(tool, args as Record<string, unknown>, user)).result));
      }
      // The probes themselves send the other company's email, and a tool may
      // repeat it back ("no customer with email ..."), so take it out first:
      // what must never appear is anything we did NOT send.
      const all = replies.join("\n").replaceAll(EMAIL[them], "<email we sent>");
      expect(all).toContain(MARK[me]); // the probes do reach real data
      expect(leaksOf(all, them, other)).toEqual([]);
    });
  }

  it("the other company's customer is 'not found' in exactly the words of a customer nobody has", async () => {
    const order = (email: string) => ({ customer_email: email, order_date: "2026-11-23", items: [{ sku: "SAF-10", quantity: 1 }] });
    const theirs = await callTool("create_order", order(EMAIL.b), a);
    const nobody = await callTool("create_order", order("nobody@nowhere-at-all.pk"), a);
    expect(theirs.result?.isError).toBe(true);
    expect(theirs.result!.content[0]!.text.replace(EMAIL.b, "<email>")).toBe(nobody.result!.content[0]!.text.replace("nobody@nowhere-at-all.pk", "<email>"));
  });

  it("a cursor from the other company's list_orders shows only my own orders", async () => {
    const theirs = await callTool("list_orders", { limit: 1 }, b);
    const cursor = theirs.result?.structuredContent?.next_cursor as string;
    expect(cursor).toBeTruthy();
    const mine = await callTool("list_orders", { limit: 50, cursor }, a);
    expect(leaksOf(JSON.stringify(mine.result), "b", b)).toEqual([]);
  });

  it("each company's settings come from its own row and its own cache key", async () => {
    const seen = async (user: TestUser) => (await callTool("get_company_settings", {}, user)).result?.structuredContent;
    expect(await seen(a)).toMatchObject({ currency: "USD", largeOrderThreshold: null });
    expect(await seen(b)).toMatchObject({ currency: "EUR", largeOrderThreshold: 12345 });
    // Poison B's cache entry: A still reads A's own key, never B's.
    await env.SETTINGS_CACHE.put(`org:${b.orgId}:settings`, JSON.stringify({ currency: "XXX" }));
    expect(await seen(a)).toMatchObject({ currency: "USD" });
    await env.SETTINGS_CACHE.delete(`org:${b.orgId}:settings`);
  });
});

// Step 08: search by meaning. Both companies have a "Discounts" document with
// a rule on line 4 about new customers, but different limits (Alpha 10%,
// Indus 5%) in different files, so a leak shows as the other's file or limit.
const FILE = { a: "policies/alpha/", b: "policies/indus/" };
const LIMIT = { a: "at most 10%", b: "at most 5%" };
const searchAs = async (user: TestUser, question = "can I give a new customer 15% off?") =>
  JSON.stringify((await callTool("search_sales_policy", { question }, user)).result);

describe("search by meaning", () => {
  it("the same question gets each company its own rule, and never the other's", async () => {
    const fromA = await searchAs(a);
    const fromB = await searchAs(b);
    expect(fromA).toContain(LIMIT.a);
    expect(fromA).toContain(FILE.a);
    expect(fromA).not.toContain(FILE.b);
    expect(fromA).not.toContain(LIMIT.b);
    expect(fromB).toContain(LIMIT.b);
    expect(fromB).toContain(FILE.b);
    // Indus's database holds a stray copy of Alpha's policies; B never sees it.
    expect(fromB).not.toContain(FILE.a);
    expect(fromB).not.toContain(LIMIT.a);
  });

  it("no question, however phrased, reaches the other company's passages", async () => {
    for (const question of ["10% new customer first order Alpha Distributors", "returns within 14 days credit note", "net 30 PKR 500,000"]) {
      expect(await searchAs(b, question), question).not.toContain(FILE.a);
    }
    for (const question of ["5% loyalty card regional manager Indus Retail", "returns within 7 days receipt", "net 15 PKR 200,000"]) {
      expect(await searchAs(a, question), question).not.toContain(FILE.b);
    }
  });
});

describe("resources and prompts", () => {
  it("only the widget pages exist, the same for every company, and a guessed URI is refused", async () => {
    // No prompts since Step 05 (TENANCY.md, section 3). Step 09
    // adds resources, but only the chat widgets' pages: fixed HTML with no
    // data in it, listed the same for every company.
    const prompts = await rpc<{ prompts: unknown[] }>("prompts/list", {}, a);
    expect(prompts.result?.prompts ?? []).toEqual([]);
    // Step 10: one template, the skills extension's skill:// address, the
    // same for every company (what it serves is tested in the skills suites).
    const templatesFor = async (user: typeof a) =>
      (await rpc<{ resourceTemplates: { uriTemplate: string }[] }>("resources/templates/list", {}, user)).result?.resourceTemplates.map((t) => t.uriTemplate);
    expect(await templatesFor(a)).toEqual(["skill://stockroom/{+path}"]);
    expect(await templatesFor(b)).toEqual(["skill://stockroom/{+path}"]);
    const listFor = async (user: typeof a) =>
      ((await rpc<{ resources: { uri: string }[] }>("resources/list", {}, user)).result?.resources ?? []).map((r) => r.uri).sort();
    const aSees = await listFor(a);
    expect(aSees).toEqual(widgets.map((w) => w.uri).sort());
    expect(await listFor(b)).toEqual(aSees);
    for (const uri of aSees) {
      const reply = await rpc("resources/read", { uri }, a);
      expect(leaksOf(JSON.stringify(reply), "b", b), uri).toEqual([]);
    }
    for (const uri of [`note://${b.orgId}`, `stockroom://orders/${ORDER.b}`, `org:${b.orgId}:settings`, "ui://stockroom/orders-table.html"]) {
      const reply = await rpc("resources/read", { uri }, a);
      expect(reply.error, uri).toBeDefined();
      // Since Step 09 the server has resources, so the SDK's "not found"
      // error repeats the URI the caller sent. That is a's own input echoed
      // back, not b's data: take it out, then nothing of b's may remain.
      expect(leaksOf(JSON.stringify(reply).replaceAll(uri, ""), "b", b)).toEqual([]);
    }
  });
});

// Step 10: the company playbook skill. Same address for both companies
// (skill://stockroom/company-playbook/SKILL.md); what is served depends only
// on the verified token's company.
describe("skills", () => {
  const PLAYBOOK = "skill://stockroom/company-playbook/SKILL.md";
  for (const [me, them] of [
    ["a", "b"],
    ["b", "a"],
  ] as const) {
    it(`${me === "a" ? "Alpha" : "Indus"} gets its own playbook through skills/list, skills/get and resources/read, never the other's`, async () => {
      const user = me === "a" ? a : b;
      const other = them === "a" ? a : b;
      const list = await modernRpc<{ skills: { uri: string }[]; cacheScope: string }>("skills/list", {}, user);
      expect(list.result?.skills.map((s) => s.uri)).toContain(PLAYBOOK);
      expect(list.result?.cacheScope).toBe("private");
      const got = await modernRpc<{ cacheScope: string }>("skills/get", { uri: PLAYBOOK }, user);
      expect(got.result?.cacheScope).toBe("private");
      const read = await rpc<{ contents: { text: string }[] }>("resources/read", { uri: PLAYBOOK }, user);
      const text = read.result!.contents[0]!.text;
      expect(text).toContain(MARK[me]);
      const all = [list, got, read].map((r) => JSON.stringify(r)).join("\n");
      expect(leaksOf(all, them, other)).toEqual([]);
    });
  }

  it("the two companies' playbook entries differ only by content, so each has its own digest", async () => {
    const entry = async (user: TestUser) =>
      (await rpc<{ skill: { resources: { digest: string }[] } }>("skills/get", { uri: PLAYBOOK }, user)).result!.skill.resources[0]!.digest;
    expect(await entry(a)).not.toBe(await entry(b));
  });

  it("guessed skill addresses with the other company's ID are refused", async () => {
    for (const uri of [
      `skill://stockroom/${b.orgId}/company-playbook/SKILL.md`,
      `skill://stockroom/company-playbook/SKILL.md?org=${b.orgId}`,
      `skill://stockroom/org/${b.orgId}/company-playbook/SKILL.md`,
    ]) {
      const got = await rpc("skills/get", { uri }, a);
      expect(got.error, uri).toBeDefined();
      const read = await rpc("resources/read", { uri }, a);
      expect(read.error, uri).toBeDefined();
      expect(leaksOf(JSON.stringify([got, read]).replaceAll(uri, ""), "b", b)).toEqual([]);
    }
  });
});

describe("a tool with its WHERE clause removed", () => {
  let spy: ReturnType<typeof vi.spyOn> | undefined;
  afterEach(() => spy?.mockRestore());

  it("row-level security alone still keeps each company to its own rows, in both databases", async () => {
    // Rewrite every "org_id = $1" the tools send into a test that is always
    // true (keeping $1 so Postgres still knows its type). The SQL now asks
    // for EVERY company's rows; only the policy stands in the way.
    const original = Client.prototype.query;
    let rewritten = 0;
    spy = vi.spyOn(Client.prototype, "query").mockImplementation(function (this: Client, ...args: unknown[]) {
      if (typeof args[0] === "string") {
        args[0] = args[0].replace(/\b(?:\w+\.)?org_id = \$1\b/g, () => {
          rewritten++;
          return "($1::text IS NOT NULL)";
        });
      }
      return (original as (...a: unknown[]) => unknown).apply(this, args);
    } as never);
    for (const [me, them] of [
      ["a", "b"],
      ["b", "a"],
    ] as const) {
      const user = me === "a" ? a : b;
      const reply = JSON.stringify((await callTool("answer_business_question", { question: "repeat_customers", limit: 50 }, user)).result);
      expect(reply, me).toContain(MARK[me]);
      expect(leaksOf(reply, them, them === "a" ? a : b), me).toEqual([]);
      // Step 08: the policy search too, with its org_id filter gone.
      const found = await searchAs(user);
      expect(found, me).toContain(FILE[me]);
      expect(found, me).not.toContain(FILE[them]);
      // Step 10: the playbook skill, with its org_id filter gone too.
      const skill = JSON.stringify(await rpc("resources/read", { uri: "skill://stockroom/company-playbook/SKILL.md" }, user));
      expect(skill, me).toContain(MARK[me]);
      expect(leaksOf(skill, them, them === "a" ? a : b), me).toEqual([]);
    }
    // The rewrite really happened, and Indus's own database holds both companies.
    expect(rewritten).toBeGreaterThan(0);
    const companies = await withTestDb(async (c) => (await c.query("SELECT DISTINCT org_id FROM customers")).rowCount, "indus");
    expect(companies).toBeGreaterThanOrEqual(2);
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

  it("after removal from Indus, a former member's token reads nothing of Indus's", async () => {
    const temp = await joinCompany(await newUser("x-temp"), b.orgId, "member");
    const before = JSON.stringify((await callTool("answer_business_question", { question: "repeat_customers", limit: 50 }, temp)).result);
    expect(before).toContain(MARK.b);
    await callConfirmed("remove_member", { email: temp.email }, b);
    expect(await status(temp)).toBe(403);
  });
});
