// Step 08: search_sales_policy and find_products, through the real /mcp
// handler, with the test embedder (EMBEDDINGS=test in vitest.config.ts).
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, rpc } from "./helpers";
import { loadPolicies, seedCompany } from "./sales-db";
import { newUser, type TestUser } from "./users";

let alpha: TestUser;
let empty: TestUser;

type Passage = { title: string; file: string; line: number; text: string; similarity: number };
const search = async (question: string, as: TestUser = alpha) => (await callTool("search_sales_policy", { question }, as)).result!;
const passagesOf = (r: Awaited<ReturnType<typeof search>>) => (r.structuredContent?.passages ?? []) as Passage[];

beforeAll(async () => {
  alpha = await newUser("search-alpha");
  empty = await newUser("search-empty");
  await seedCompany(alpha.orgId);
  await loadPolicies(alpha.orgId, "alpha");
});

describe("search_sales_policy", () => {
  it("finds the rule a question is about, in the user's own words, with document and line", async () => {
    const r = await search("can I give a first-time buyer 15% off?");
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent?.abstained).toBe(false);
    const top = passagesOf(r)[0]!;
    expect(top).toMatchObject({ title: "Discounts", file: "policies/alpha/discounts.md", line: 4 });
    expect(top.text).toContain("at most 10%");
    expect(r.content[0]!.text).toContain("Discounts, line 4");
  });

  it("returns at most three passages, closest first, all above the threshold", async () => {
    const r = await search("what discount needs the sales manager's approval?");
    const ps = passagesOf(r);
    expect(ps.length).toBeGreaterThan(0);
    expect(ps.length).toBeLessThanOrEqual(3);
    for (const [i, p] of ps.entries()) {
      expect(p.similarity).toBeGreaterThanOrEqual(r.structuredContent!.threshold as number);
      if (i > 0) expect(p.similarity).toBeLessThanOrEqual(ps[i - 1]!.similarity);
    }
  });

  it("abstains on a question the policies don't cover, and offers no passage", async () => {
    const r = await search("what is our policy on employee parking?");
    expect(r.structuredContent).toMatchObject({ abstained: true, passages: [] });
    expect(r.content[0]!.text).toMatch(/don't cover/);
  });

  it("says plainly when a company has loaded no policies at all", async () => {
    const r = await search("can I give a new customer 15% off?", empty);
    expect(r.structuredContent).toMatchObject({ abstained: true, passages: [] });
    expect(r.content[0]!.text).toMatch(/no sales policies loaded/);
  });

  it("rejects an empty or huge question before any search runs", async () => {
    expect((await callTool("search_sales_policy", { question: "  " }, alpha)).result?.isError).toBe(true);
    expect((await callTool("search_sales_policy", { question: "x".repeat(501) }, alpha)).result?.isError).toBe(true);
  });

  it("has no input that could name a company, and is marked read-only", async () => {
    const tools = (await rpc<{ tools: { name: string; inputSchema: { properties: object }; annotations: Record<string, boolean> }[] }>("tools/list", {}, alpha)).result!.tools;
    for (const name of ["search_sales_policy", "find_products"]) {
      const tool = tools.find((t) => t.name === name)!;
      expect(Object.keys(tool.inputSchema.properties).join(",")).not.toMatch(/org|company|tenant|user/i);
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
  });
});

describe("find_products", () => {
  it("finds a product by what it is for", async () => {
    const r = (await callTool("find_products", { description: "something to wash greasy pans" }, alpha)).result!;
    const products = r.structuredContent?.products as { sku: string }[];
    expect(products[0]!.sku).toBe("DISH-LIQ-1");
  });

  it("puts a product named by its exact SKU first, then fills in by meaning", async () => {
    const r = (await callTool("find_products", { description: "what's the price of SPC-HLD-200?" }, alpha)).result!;
    const products = r.structuredContent?.products as { sku: string; matchedBy: string }[];
    expect(products[0]).toMatchObject({ sku: "SPC-HLD-200", matchedBy: "code" });
  });

  it("a SKU the company doesn't have matches nothing by code", async () => {
    const r = (await callTool("find_products", { description: "do you have ZZZ-999 for employee parking?" }, alpha)).result!;
    expect(r.structuredContent).toMatchObject({ abstained: true, products: [] });
  });

  it("abstains when nothing in the catalog fits", async () => {
    const r = (await callTool("find_products", { description: "employee parking permit" }, alpha)).result!;
    expect(r.structuredContent).toMatchObject({ abstained: true, products: [] });
  });
});
