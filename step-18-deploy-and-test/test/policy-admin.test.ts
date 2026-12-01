// Step 08: add_policy_document, the admin tool that adds or replaces one of
// the company's policy documents.
import { beforeAll, describe, expect, it } from "vitest";
import { callConfirmed, callTool, rpc } from "./helpers";
import { withTestDb } from "./sales-db";
import { joinCompany, newUser, type TestUser } from "./users";

let admin: TestUser;
let member: TestUser;

const DELIVERY_V1 = "# Delivery\nOwner: Logistics.\n\n1. Orders placed before noon are delivered the next working day.\n2. Delivery is free for orders above PKR 50,000.\n";
const DELIVERY_V2 = "# Delivery\nOwner: Logistics.\n\n1. Orders placed before 3 pm are delivered the next working day.\n";

const add = (args: Record<string, unknown>, as: TestUser = admin) => callConfirmed("add_policy_document", args, as).then((r) => r.result!);
const search = (question: string, as: TestUser = admin) => callTool("search_sales_policy", { question }, as).then((r) => r.result!);
const passagesIn = (orgId: string, documentId: string) =>
  withTestDb(async (db) => (await db.query("SELECT line, content FROM policy_passages WHERE org_id = $1 AND document_id = $2 ORDER BY line", [orgId, documentId])).rows);

beforeAll(async () => {
  admin = await newUser("policy-admin"); // the creator of a company is its owner/admin
  member = await joinCompany(await newUser("policy-member"), admin.orgId, "member");
});

describe("add_policy_document", () => {
  it("lets an admin add a document, which search can then find and cite", async () => {
    const r = await add({ document_id: "delivery", content: DELIVERY_V1 });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ documentId: "delivery", title: "Delivery", passages: 2, replaced: false });
    const found = await search("when will my order be delivered?");
    expect(found.structuredContent?.passages).toEqual(expect.arrayContaining([expect.objectContaining({ title: "Delivery", line: 4 })]));
  });

  it("replaces the previous version completely: no old rule survives", async () => {
    const r = await add({ document_id: "delivery", content: DELIVERY_V2 });
    expect(r.structuredContent).toMatchObject({ passages: 1, replaced: true });
    expect(await passagesIn(admin.orgId, "delivery")).toEqual([{ line: 4, content: "Orders placed before 3 pm are delivered the next working day." }]);
  });

  it("refuses a member, and saves nothing", async () => {
    const r = await add({ document_id: "sneaky", content: DELIVERY_V1 }, member);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/only company admins/);
    expect(await passagesIn(admin.orgId, "sneaky")).toEqual([]);
  });

  it("refuses a document with no numbered rules, a bad id or too much text, with a clear message", async () => {
    const noRules = await add({ document_id: "notes", content: "# Notes\nJust some thoughts, no rules." });
    expect(noRules.isError).toBe(true);
    expect(noRules.content[0]!.text).toMatch(/Nothing was saved: No numbered rules/);
    expect((await add({ document_id: "Bad Id!", content: DELIVERY_V1 })).isError).toBe(true);
    expect((await add({ document_id: "huge", content: `# Huge\n1. ${"x".repeat(20_001)}` })).isError).toBe(true);
  });

  it("a failed replace leaves the old version in place", async () => {
    // A rule over 1,000 characters fails while splitting, before anything is deleted.
    const r = await add({ document_id: "delivery", content: `# Delivery\n1. ${"y".repeat(1001)}` });
    expect(r.isError).toBe(true);
    expect(await passagesIn(admin.orgId, "delivery")).toHaveLength(1);
  });

  it("is marked destructive and idempotent, and takes no company or user", async () => {
    const tools = (await rpc<{ tools: { name: string; inputSchema: { properties: object }; annotations: Record<string, boolean> }[] }>("tools/list", {}, admin)).result!.tools;
    const tool = tools.find((t) => t.name === "add_policy_document")!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
    // Step 16: plus the two confirmation fields; still no company or user ID.
    expect(Object.keys(tool.inputSchema.properties).sort()).toEqual(["confirm_text", "confirmation_code", "content", "document_id"]);
  });

  it("remove_policy_document retires a document so search can't cite it, and refuses members", async () => {
    expect((await callConfirmed("remove_policy_document", { document_id: "delivery" }, member)).result?.isError).toBe(true);
    expect(await passagesIn(admin.orgId, "delivery")).toHaveLength(1);
    const r = (await callConfirmed("remove_policy_document", { document_id: "delivery" }, admin)).result!;
    expect(r.structuredContent).toMatchObject({ removed: true, title: "Delivery" });
    expect(await passagesIn(admin.orgId, "delivery")).toEqual([]);
    const found = await search("when will my order be delivered?");
    expect(JSON.stringify(found.structuredContent)).not.toContain("Delivery");
    // Twice is harmless.
    expect((await callConfirmed("remove_policy_document", { document_id: "delivery" }, admin)).result?.structuredContent).toMatchObject({ removed: false });
  });
});
