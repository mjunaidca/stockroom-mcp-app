// The three sales tools, against the demo data copied into one company.
// Expected numbers come from the sample spreadsheet in 0001 (they change
// only if db/generate-flat-sales.ts changes).
import { beforeAll, describe, expect, it } from "vitest";
import { callTool, rpc } from "./helpers";
import { seedCompany } from "./sales-db";
import { newUser, type TestUser } from "./users";
import { QUESTIONS } from "../src/sales/sales";

let owner: TestUser;
type Row = Record<string, string | number | null>;
const ask = async (args: Record<string, unknown>) => {
  const reply = await callTool("answer_business_question", args, owner);
  return reply.result!;
};
const rowsOf = (result: { structuredContent?: Record<string, unknown> }) => result.structuredContent?.rows as Row[];

beforeAll(async () => {
  owner = await newUser("sales-owner");
  await seedCompany(owner.orgId);
});

describe("tools/list", () => {
  it("lists the tools, with the right hints for each", async () => {
    const reply = await rpc<{ tools: { name: string; annotations?: Record<string, boolean> }[] }>("tools/list", {}, owner);
    const tools = reply.result!.tools;
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_policy_document",
      "bulk_import_orders",
      "add_to_order_draft",
      "answer_business_question",
      "approve_report",
      "clear_order_draft",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_products",
      "get_company_playbook",
      "get_dashboard_panel",
      "get_company_settings",
      "show_sales_dashboard",
      "get_import_status",
      // Step 20: plan and usage (free to call), and the upgrade link.
      "get_my_plan",
      "get_report_status",
      "get_sales_summary",
      "invite_member",
      // Step 16: the audit log (admin only).
      "list_audit_log",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      // Step 15: the events fallback for clients without the Events extension.
      "list_recent_events",
      "prepare_order",
      "remove_member",
      "remove_policy_document",
      "search_sales_policy",
      "start_sales_report",
      "submit_order_draft",
      "update_company_playbook",
      "upgrade_plan",
      "view_order_draft",
      "update_company_settings",
    ].sort());
    // Step 07: four tools change something. Two of them overwrite or remove
    // (destructive); create_order and invite_member only add.
    // Step 08: add_policy_document replaces a document, so it is destructive too.
    // Step 10: update_company_playbook replaces the playbook, so it is destructive too.
    // Step 11: the draft tools. add_to_order_draft and submit_order_draft only add;
    // clear_order_draft throws the draft away, so it is destructive.
    // Step 12: bulk_import_orders only adds (and never twice for one order_ref).
    // Step 13: start_sales_report only adds (and hands back an open report
    // for the same year instead of starting a second one).
    // approve_report only sends the approval (publishing adds, removes nothing).
    const writes = ["approve_report", "start_sales_report", "bulk_import_orders", "create_order", "invite_member", "update_company_settings", "remove_member", "add_policy_document", "remove_policy_document", "update_company_playbook", "add_to_order_draft", "clear_order_draft", "submit_order_draft"];
    const destructive = ["update_company_settings", "remove_member", "add_policy_document", "remove_policy_document", "update_company_playbook", "clear_order_draft"];
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(!writes.includes(tool.name));
      expect(tool.annotations?.destructiveHint, tool.name).toBe(destructive.includes(tool.name));
      expect(tool.annotations?.openWorldHint, tool.name).toBe(false);
    }
    expect(tools.find((t) => t.name === "create_order")?.annotations?.idempotentHint).toBe(false);
  });
});

describe("tools/list works in every client", () => {
  it("publishes only regex patterns that any engine can read (no \\p{...} classes)", async () => {
    // Step 10: a \p{L} pattern in update_company_playbook's schema made
    // ChatGPT refuse the whole connector; Python's re module has no \p.
    const tools = (await rpc<{ tools: unknown[] }>("tools/list", {}, owner)).result!.tools;
    const patterns = [...JSON.stringify(tools).matchAll(/"pattern":"((?:[^"\\]|\\.)*)"/g)].map((m) => JSON.parse(`"${m[1]}"`) as string);
    expect(patterns.length).toBeGreaterThan(0);
    for (const pattern of patterns) expect(pattern, pattern).not.toMatch(/\\[pP]\{|\(\?<[=!]/);
  });
});

describe("describe_schema", () => {
  it("describes the five tables with their keys and this company's row counts", async () => {
    const reply = await callTool("describe_schema", {}, owner);
    const tables = reply.result?.structuredContent?.tables as { table: string; primaryKey: string; foreignKeys: string[]; rowsForYourCompany: number }[];
    expect(tables.map((t) => t.table)).toEqual(["categories", "products", "customers", "orders", "order_items"]);
    const items = tables.find((t) => t.table === "order_items")!;
    expect(items.primaryKey).toBe("PRIMARY KEY (org_id, order_id, product_id)");
    // Every foreign key carries the company.
    for (const fk of tables.flatMap((t) => t.foreignKeys)) expect(fk).toMatch(/^FOREIGN KEY \(org_id, /);
    expect(tables.find((t) => t.table === "orders")!.rowsForYourCompany).toBe(170);
  });

  it("adds the flat spreadsheet only when asked", async () => {
    const reply = await callTool("describe_schema", { include_staging: true }, owner);
    const tables = reply.result?.structuredContent?.tables as { table: string; rowsForYourCompany: number }[];
    expect(tables.at(-1)).toMatchObject({ table: "staging.flat_sales", rowsForYourCompany: 324 });
  });
});

describe("answer_business_question", () => {
  it("answers every one of the seven questions", async () => {
    expect(QUESTIONS).toHaveLength(7);
    for (const question of QUESTIONS) {
      const result = await ask({ question, to: "2026-11-27" });
      expect(result.isError, question).toBeFalsy();
      expect(rowsOf(result).length, question).toBeGreaterThan(0);
    }
  });

  it("no longer offers the three questions get_sales_summary answers (Step 10: one question, one tool)", async () => {
    for (const question of ["monthly_revenue", "top_products", "best_customers"]) {
      expect((await ask({ question })).isError, question).toBe(true);
    }
  });

  it("monthly revenue (now get_sales_summary's) adds up to the whole year, which equals the spreadsheet once it is split into one product per row", async () => {
    const summary = await callTool("get_sales_summary", { group_by: "month", limit: 50 }, owner);
    const rows = summary.result!.structuredContent?.groups as Row[];
    expect(rows).toHaveLength(12);
    const total = rows.reduce((sum, row) => sum + Number(row.revenue), 0);
    expect(total).toBeCloseTo(8_724_670, 2);
  });

  it("filters by period and caps rows", async () => {
    const result = await ask({ question: "revenue_by_city", from: "2026-01-01", to: "2026-03-31", limit: 50 });
    expect(rowsOf(result).length).toBeGreaterThan(0);
    const top = await ask({ question: "repeat_customers", limit: 3 });
    expect(rowsOf(top)).toHaveLength(3);
    expect(top.structuredContent?.truncated).toBe(true);
  });

  it("shows the planted facts: a product never sold, the oil price rise, a lapsed customer", async () => {
    const unsold = rowsOf(await ask({ question: "unsold_products" })).map((row) => row.sku);
    expect(unsold).toEqual(["TEA-GRN-25"]);
    const prices = rowsOf(await ask({ question: "price_changes" }));
    expect(prices).toEqual([expect.objectContaining({ sku: "OIL-CAN-5", lowest_price_charged: 2450, highest_price_charged: 2690 })]);
    const lapsed = rowsOf(await ask({ question: "lapsed_customers", to: "2026-11-27", limit: 50 })).map((row) => row.customer);
    expect(lapsed).toContain("Quetta Corner Store");
  });

  it("rejects bad input with a clear error, before touching the database", async () => {
    expect((await ask({ question: "delete_everything" })).isError).toBe(true);
    expect((await ask({ question: "revenue_by_city", from: "2026-02-31" })).isError).toBe(true);
    expect((await ask({ question: "revenue_by_city", limit: 500 })).isError).toBe(true);
    const backwards = await ask({ question: "revenue_by_city", from: "2026-05-01", to: "2026-01-01" });
    expect(backwards.isError).toBe(true);
    expect(backwards.content[0]!.text).toContain("from (2026-05-01) is after to (2026-01-01)");
  });

  it("treats a value that looks like SQL as just a value", async () => {
    // Not a valid date, so the schema stops it; and even if it got through,
    // $2 is sent apart from the SQL text and could never run.
    const result = await ask({ question: "revenue_by_city", from: "2026-01-01'; DROP TABLE orders; --" });
    expect(result.isError).toBe(true);
    // The orders are all still there.
    const summary = await callTool("get_sales_summary", { group_by: "month", limit: 50 }, owner);
    expect(summary.result!.structuredContent?.groups as Row[]).toHaveLength(12);
  });
});

describe("compare_designs", () => {
  it("finds the customer with two cities and two names, and the one clean row for it", async () => {
    const result = (await callTool("compare_designs", { comparison: "customer_details" }, owner)).result!;
    const flat = result.structuredContent?.flat as Row[];
    const alNoor = flat.find((row) => row.email === "orders@alnoor-mart.pk")!;
    expect(alNoor.cities_in_file).toBe("Hyderabad | Karachi");
    expect(alNoor.names_in_file).toBe("Al Noor Mart | Al-Noor Mart");
    expect(result.structuredContent?.normalized).toContainEqual({ email: "orders@alnoor-mart.pk", name: "Al-Noor Mart", city: "Karachi" });
  });

  it("finds the second spelling and the second buyer", async () => {
    const names = (await callTool("compare_designs", { comparison: "product_names" }, owner)).result!;
    expect(names.structuredContent?.flat).toEqual([expect.objectContaining({ sku: "RICE-BAS-5" })]);
    const buyers = (await callTool("compare_designs", { comparison: "category_buyers" }, owner)).result!;
    expect((buyers.structuredContent?.flat as Row[]).find((row) => row.category === "Beverages")?.buyers_in_file).toBe("Hira Malik | Kamran Shah");
    expect(buyers.structuredContent?.normalized).toContainEqual({ category: "Beverages", buyer: "Kamran Shah" });
  });

  it("shows the spreadsheet's revenue report losing money", async () => {
    const result = (await callTool("compare_designs", { comparison: "revenue_by_product" }, owner)).result!;
    expect(result.structuredContent?.finding).toMatch(/had to skip 6 row/);
    const flatNames = (result.structuredContent?.flat as Row[]).map((row) => row.product);
    expect(flatNames).toEqual(expect.arrayContaining(["Basmati Rice 5kg", "Basmati Rice 5 kg"]));
  });
});
