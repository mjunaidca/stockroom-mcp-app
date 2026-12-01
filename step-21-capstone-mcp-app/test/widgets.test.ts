// Step 09: the chat widgets. The build's promises, checked on what the Worker
// really bundles (src/sales/widgets.ts), and the MCP Apps wiring, checked through
// the real /mcp endpoint the way Claude and ChatGPT see it.
import { beforeAll, describe, expect, it } from "vitest";
import { widget, widgets } from "../src/sales/widgets";
import { callTool, rpc } from "./helpers";
import { seedCompany } from "./sales-db";
import { newUser, type TestUser } from "./users";

type Tool = { name: string; _meta?: { ui?: { resourceUri?: string } } };
type Resource = { uri: string; mimeType?: string };
type Contents = { uri: string; mimeType?: string; text?: string };

describe("built widgets", () => {
  it("has the dashboard, the orders table, the sales chart, the order form and the report status", () => {
    expect(widgets.map((w) => w.name).sort()).toEqual(["dashboard", "order-form", "orders-table", "plan-usage", "sales-chart", "task-status"]);
  });

  for (const w of widgets) {
    it(`${w.name} is one self-contained page`, () => {
      expect(w.html).toMatch(/^<!doctype html>/i);
      // No script or stylesheet loaded from anywhere else: the host's sandbox
      // would block it (no CSP domains declared), and it would be a way for
      // the page to change after review.
      expect(w.html).not.toMatch(/<script[^>]+src=/i);
      expect(w.html).not.toMatch(/<link[^>]+rel="stylesheet"/i);
      expect(w.html).toContain("<script");
    });

    it(`${w.name} has a versioned ui:// address`, () => {
      expect(w.uri).toMatch(new RegExp(`^ui://stockroom/${w.name}-[0-9a-f]{8}\\.html$`));
    });
  }
});

describe("MCP Apps wiring", () => {
  let alpha: TestUser;
  let beta: TestUser;
  beforeAll(async () => {
    alpha = await newUser("widgets-alpha");
    beta = await newUser("widgets-beta");
    await seedCompany(alpha.orgId);
  });

  it("list_orders names the OrdersTable widget", async () => {
    const tools = (await rpc<{ tools: Tool[] }>("tools/list", {}, alpha)).result!.tools;
    const listOrders = tools.find((t) => t.name === "list_orders")!;
    expect(listOrders._meta?.ui?.resourceUri).toBe(widget("orders-table").uri);
  });

  it("get_sales_summary names the SalesChart and prepare_order the OrderForm", async () => {
    const tools = (await rpc<{ tools: (Tool & { annotations?: { readOnlyHint?: boolean } })[] }>("tools/list", {}, alpha)).result!.tools;
    expect(tools.find((t) => t.name === "get_sales_summary")!._meta?.ui?.resourceUri).toBe(widget("sales-chart").uri);
    const form = tools.find((t) => t.name === "prepare_order")!;
    expect(form._meta?.ui?.resourceUri).toBe(widget("order-form").uri);
    // Opening the form must be harmless: the write is create_order, on Submit.
    expect(form.annotations?.readOnlyHint).toBe(true);
    // create_order has no screen of its own; it is what the form calls.
    expect(tools.find((t) => t.name === "create_order")!._meta?.ui).toBeUndefined();
  });

  it("start_sales_report and get_report_status name the TaskStatus widget (step 14)", async () => {
    const tools = (await rpc<{ tools: Tool[] }>("tools/list", {}, alpha)).result!.tools;
    for (const name of ["start_sales_report", "get_report_status"]) {
      expect(tools.find((t) => t.name === name)!._meta?.ui?.resourceUri).toBe(widget("task-status").uri);
    }
    // Approving has no screen: publishing stays a deliberate step.
    expect(tools.find((t) => t.name === "approve_report")!._meta?.ui).toBeUndefined();
  });

  it("lists every widget as an MCP App resource", async () => {
    const resources = (await rpc<{ resources: Resource[] }>("resources/list", {}, alpha)).result!.resources;
    for (const w of widgets) {
      expect(resources).toContainEqual(expect.objectContaining({ uri: w.uri, mimeType: "text/html;profile=mcp-app" }));
    }
  });

  it("serves the page with the MCP Apps type", async () => {
    const uri = widget("orders-table").uri;
    const read = (await rpc<{ contents: Contents[] }>("resources/read", { uri }, alpha)).result!.contents;
    expect(read).toEqual([{ uri, mimeType: "text/html;profile=mcp-app", text: widget("orders-table").html }]);
  });

  // Tenant isolation: the page itself holds no data, so it is the same for
  // every company. The data comes only from the tool's result.
  it("serves every company the same page, with no data in it", async () => {
    const uri = widget("orders-table").uri;
    const a = (await rpc<{ contents: Contents[] }>("resources/read", { uri }, alpha)).result!.contents[0]!.text;
    const b = (await rpc<{ contents: Contents[] }>("resources/read", { uri }, beta)).result!.contents[0]!.text;
    expect(a).toBe(b);
    expect(a).not.toContain("SO-");
  });

  // What the widget shows is exactly the tool's result: alpha's orders for
  // alpha, nothing for a company with no orders. "Load more" is the same
  // tool call, so the same check applies to every page the widget fetches.
  it("feeds the widget only the caller's own orders", async () => {
    const mine = (await callTool("list_orders", {}, alpha)).result!;
    expect((mine.structuredContent?.orders as unknown[]).length).toBeGreaterThan(0);
    const theirs = (await callTool("list_orders", {}, beta)).result!;
    expect(theirs.structuredContent?.orders).toEqual([]);
    const next = (await callTool("list_orders", { cursor: mine.structuredContent?.next_cursor }, beta)).result!;
    expect(next.structuredContent?.orders ?? []).toEqual([]);
  });

  it("fills the order form with the caller's own customers and products only", async () => {
    const mine = (await callTool("prepare_order", {}, alpha)).result!;
    const opts = mine.structuredContent as { customers: { email: string }[]; products: { sku: string }[]; truncated: boolean };
    expect(opts.customers.length).toBeGreaterThan(0);
    expect(opts.products.length).toBeGreaterThan(0);
    expect(opts.truncated).toBe(false);
    const theirs = (await callTool("prepare_order", {}, beta)).result!;
    expect(theirs.structuredContent).toMatchObject({ customers: [], products: [], truncated: false });
  });

  // What the form's Submit sends is an ordinary create_order call, checked
  // under the caller's company: alpha's customer and SKU work for alpha, and
  // the same arguments from beta are refused without saying they exist.
  it("records what the form submits, and only for the caller's company", async () => {
    const opts = (await callTool("prepare_order", {}, alpha)).result!.structuredContent as {
      customers: { email: string }[];
      products: { sku: string }[];
    };
    const args = { customer_email: opts.customers[0]!.email, items: [{ sku: opts.products[0]!.sku, quantity: 2 }] };
    const made = (await callTool("create_order", args, alpha)).result!;
    expect(made.isError).toBeFalsy();
    expect(made.structuredContent?.order_number).toMatch(/^SO-/);
    const refused = (await callTool("create_order", args, beta)).result!;
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toContain("No customer with the email");
  });

  // The pre-fill: what the model knows is matched only against the caller's
  // own lists. Alpha's customer and SKU pre-fill for alpha; the very same
  // words from beta pre-fill nothing, and the notes don't reveal that they
  // exist elsewhere.
  it("pre-fills only from the caller's own customers and products", async () => {
    const opts = (await callTool("prepare_order", {}, alpha)).result!.structuredContent as {
      customers: { email: string; name: string }[];
      products: { sku: string }[];
    };
    const ask = {
      customer: opts.customers[0]!.name,
      items: [
        { sku: opts.products[0]!.sku, quantity: 3 },
        { sku: opts.products[0]!.sku, quantity: 2 },
        { sku: "NOPE-1", quantity: 1 },
      ],
    };
    const mine = (await callTool("prepare_order", ask, alpha)).result!.structuredContent as { draft: { customer_email: string | null; items: unknown[]; notes: string[] } };
    expect(mine.draft.customer_email).toBe(opts.customers[0]!.email);
    expect(mine.draft.items).toEqual([{ sku: opts.products[0]!.sku, quantity: 5 }]);
    expect(mine.draft.notes).toEqual(["NOPE-1 is not in your catalog; pick the product from the list."]);
    const theirs = (await callTool("prepare_order", ask, beta)).result!.structuredContent as { draft: { customer_email: string | null; items: unknown[]; notes: string[] } };
    expect(theirs.draft.customer_email).toBeNull();
    expect(theirs.draft.items).toEqual([]);
    expect(theirs.draft.notes[0]).toContain("No customer matches");
    expect(JSON.stringify(theirs)).not.toContain(opts.customers[0]!.email);
  });
});
