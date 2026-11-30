// Step 09: the chat widgets. The build's promises, checked on what the Worker
// really bundles (src/widgets.ts), and the MCP Apps wiring, checked through
// the real /mcp endpoint the way Claude and ChatGPT see it.
import { beforeAll, describe, expect, it } from "vitest";
import { widget, widgets } from "../src/widgets";
import { callTool, rpc } from "./helpers";
import { seedCompany } from "./sales-db";
import { newUser, type TestUser } from "./users";

type Tool = { name: string; _meta?: { ui?: { resourceUri?: string } } };
type Resource = { uri: string; mimeType?: string };
type Contents = { uri: string; mimeType?: string; text?: string };

describe("built widgets", () => {
  it("has the orders table", () => {
    expect(widgets.map((w) => w.name)).toContain("orders-table");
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
});
