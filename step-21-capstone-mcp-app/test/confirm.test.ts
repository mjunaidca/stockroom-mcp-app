// Step 16, prompt 4: destructive tools ask first (src/platform/confirm.ts). What must hold:
// - a client that can show a form gets input_required (the question and a
//   sealed requestState); nothing happens until the person answers;
// - the right answer with the same arguments does it, once;
// - a changed, expired or another company's requestState is refused before
//   our code runs (-32602), and a retry with different arguments, a wrong
//   typed text or a "decline" changes nothing;
// - a client without forms gets the two-call fallback, with the same checks
//   on the confirmation_code it sends back;
// - yes/no tools (clear_order_draft, update_company_settings) need only a yes.
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { createRequestStateCodec } from "@modelcontextprotocol/server";
import { callTool, modernRpc, refillWrites, type ToolResult } from "./helpers";
import { joinCompany, newUser, type TestUser } from "./users";
import { seedCompany } from "./sales-db";

const FORMS = { elicitation: { form: {} } };

type Asked = {
  resultType?: string;
  inputRequests?: { confirm?: { method: string; params: { message: string; requestedSchema: { properties: Record<string, unknown> } } } };
  requestState?: string;
} & Partial<ToolResult>;

const ask = (as: TestUser, name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  modernRpc<Asked>("tools/call", { name, arguments: args, ...extra }, as, FORMS);
const answer = (as: TestUser, name: string, args: Record<string, unknown>, requestState: string, content: Record<string, unknown>, action = "accept") =>
  ask(as, name, args, { requestState, inputResponses: { confirm: { action, content } } });

let admin: TestUser;
let ali: TestUser;
const isMember = async (user: TestUser, orgId: string) =>
  (await env.DB.prepare(`SELECT 1 AS x FROM "member" WHERE "userId" = ? AND "organizationId" = ?`).bind(user.userId, orgId).first()) !== null;

beforeEach(async () => {
  admin = await newUser("confirm-admin");
  ali = await joinCompany(await newUser("confirm-ali"), admin.orgId, "member");
  await refillWrites(admin);
});

describe("with a form (elicitation)", () => {
  it("asks first: input_required with the exact action and a sealed requestState; nothing is removed yet", async () => {
    const first = (await ask(admin, "remove_member", { email: ali.email })).result!;
    expect(first.resultType).toBe("input_required");
    expect(first.inputRequests?.confirm?.method).toBe("elicitation/create");
    expect(first.inputRequests?.confirm?.params.message).toContain(`Remove ${ali.email} from this company`);
    expect(first.inputRequests?.confirm?.params.message).toContain(`type: ${ali.email}`);
    // Only something to type: never a password, token or card field.
    expect(Object.keys(first.inputRequests!.confirm!.params.requestedSchema.properties)).toEqual(["confirm_text"]);
    expect(first.requestState).toMatch(/^v1\./);
    expect(await isMember(ali, admin.orgId)).toBe(true);
  });

  it("the right typed answer with the same arguments removes them", async () => {
    const { requestState } = (await ask(admin, "remove_member", { email: ali.email })).result!;
    const done = (await answer(admin, "remove_member", { email: ali.email }, requestState!, { confirm_text: ali.email.toUpperCase() })).result!;
    expect(done.isError).toBeFalsy();
    // The model never sees the form, so the result says it happened (live test, Claude).
    expect(done.content![0]!.text).toContain(`The user confirmed this in the server's form, typing ${ali.email}.`);
    expect(await isMember(ali, admin.orgId)).toBe(false);
  });

  it("a wrong typed answer, or a decline, changes nothing", async () => {
    const { requestState } = (await ask(admin, "remove_member", { email: ali.email })).result!;
    const wrong = (await answer(admin, "remove_member", { email: ali.email }, requestState!, { confirm_text: "yes" })).result!;
    expect(wrong.isError).toBe(true);
    expect(wrong.content![0]!.text).toMatch(/did not match\. Nothing was changed/);
    const declined = (await answer(admin, "remove_member", { email: ali.email }, requestState!, {}, "decline")).result!;
    expect(declined.content![0]!.text).toMatch(/did not confirm\. Nothing was changed/);
    expect(await isMember(ali, admin.orgId)).toBe(true);
  });

  it("a confirmation for one person can't remove another (arguments changed on the retry)", async () => {
    const bilal = await joinCompany(await newUser("confirm-bilal"), admin.orgId, "member");
    const { requestState } = (await ask(admin, "remove_member", { email: ali.email })).result!;
    const swapped = (await answer(admin, "remove_member", { email: bilal.email }, requestState!, { confirm_text: bilal.email })).result!;
    expect(swapped.isError).toBe(true);
    expect(swapped.content![0]!.text).toMatch(/different action or different details/);
    expect(await isMember(bilal, admin.orgId)).toBe(true);
  });

  it("a requestState changed by one character is refused before the tool runs (-32602)", async () => {
    const { requestState } = (await ask(admin, "remove_member", { email: ali.email })).result!;
    const tampered = requestState!.slice(0, -2) + (requestState!.endsWith("A") ? "BB" : "AA");
    const reply = await answer(admin, "remove_member", { email: ali.email }, tampered, { confirm_text: ali.email });
    expect(reply.error).toMatchObject({ code: -32602, data: { reason: "invalid_request_state" } });
    expect(await isMember(ali, admin.orgId)).toBe(true);
  });

  it("another company's admin replaying the confirmation is refused (-32602): it is bound to company and person", async () => {
    const { requestState } = (await ask(admin, "remove_member", { email: ali.email })).result!;
    const outsider = await newUser("confirm-outsider"); // admin of their own company
    await joinCompany(ali, outsider.orgId, "member"); // so the same email exists there too
    const reply = await answer(outsider, "remove_member", { email: ali.email }, requestState!, { confirm_text: ali.email });
    expect(reply.error).toMatchObject({ code: -32602 });
    expect(await isMember(ali, outsider.orgId)).toBe(true);
    expect(await isMember(ali, admin.orgId)).toBe(true);
  });

  it("a colleague admin in the SAME company can't use it either: it belongs to the person who was asked", async () => {
    const other = await joinCompany(await newUser("confirm-coadmin"), admin.orgId, "admin");
    const { requestState } = (await ask(admin, "remove_member", { email: ali.email })).result!;
    expect((await answer(other, "remove_member", { email: ali.email }, requestState!, { confirm_text: ali.email })).error).toMatchObject({ code: -32602 });
    expect(await isMember(ali, admin.orgId)).toBe(true);
  });

  it("an expired confirmation is refused (-32602)", async () => {
    // Sealed with the server's key and binding, but valid for 1 second.
    const shortLived = createRequestStateCodec({ key: env.CONFIRM_KEY, ttlSeconds: 1, bind: () => `${admin.orgId}\0${admin.userId}` });
    const { requestState } = (await ask(admin, "remove_member", { email: ali.email })).result!;
    const sealed = JSON.parse(atob(requestState!.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))).p;
    // Our bind ignores the context, so an empty one is enough here.
    const old = await shortLived.mint(sealed, {} as never);
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    expect((await answer(admin, "remove_member", { email: ali.email }, old, { confirm_text: ali.email })).error).toMatchObject({ code: -32602 });
    expect(await isMember(ali, admin.orgId)).toBe(true);
  });

  it("a member is refused by the role check before any question is asked", async () => {
    const reply = (await ask(ali, "remove_member", { email: admin.email })).result!;
    expect(reply.resultType).not.toBe("input_required");
    expect(reply.content![0]!.text).toMatch(/Permission denied \(403\)/);
  });
});

describe("without a form: the two-call fallback", () => {
  const codeFrom = (r: ToolResult) => /confirmation_code: "([^"]+)"/.exec(r.content[0]!.text)?.[1];

  it("the first call changes nothing and returns a code and what to type", async () => {
    const first = (await callTool("remove_member", { email: ali.email }, admin)).result!;
    expect(first.isError).toBe(true);
    expect(first.content[0]!.text).toMatch(/Not done yet: this needs the user's confirmation/);
    expect(first.content[0]!.text).toContain(`Ask them to type ${ali.email} to confirm.`);
    expect(codeFrom(first)).toMatch(/^v1\./);
    expect(await isMember(ali, admin.orgId)).toBe(true);
  });

  it("code + the right text does it; a wrong text or another person's code does not", async () => {
    const code = codeFrom((await callTool("remove_member", { email: ali.email }, admin)).result!)!;
    const wrong = (await callTool("remove_member", { email: ali.email, confirmation_code: code, confirm_text: "ok" }, admin)).result!;
    expect(wrong.content[0]!.text).toMatch(/did not match/);
    const outsider = await newUser("fallback-outsider");
    await joinCompany(ali, outsider.orgId, "member");
    const stolen = (await callTool("remove_member", { email: ali.email, confirmation_code: code, confirm_text: ali.email }, outsider)).result!;
    expect(stolen.content[0]!.text).toMatch(/invalid, expired .* or belongs to someone else/);
    expect(await isMember(ali, outsider.orgId)).toBe(true);
    const done = (await callTool("remove_member", { email: ali.email, confirmation_code: code, confirm_text: ali.email }, admin)).result!;
    expect(done.isError).toBeFalsy();
    expect(await isMember(ali, admin.orgId)).toBe(false);
  });

  it("a code for one document can't remove another", async () => {
    await callTool("add_policy_document", { document_id: "returns", content: "# Returns\n1. Returns are accepted within 7 days." }, admin);
    await callTool("add_policy_document", { document_id: "credit", content: "# Credit\n1. Credit terms are 30 days." }, admin);
    const code = codeFrom((await callTool("remove_policy_document", { document_id: "returns" }, admin)).result!)!;
    const swapped = (await callTool("remove_policy_document", { document_id: "credit", confirmation_code: code, confirm_text: "credit" }, admin)).result!;
    expect(swapped.content[0]!.text).toMatch(/different action or different details/);
  });
});

describe("yes/no tools", () => {
  it("clear_order_draft asks for a yes (no typing), and asks nothing when there is no draft", async () => {
    await seedCompany(admin.orgId);
    await refillWrites(ali);
    expect((await ask(ali, "clear_order_draft", {})).result!.structuredContent).toEqual({ cleared: false });
    await callTool("add_to_order_draft", { items: [{ sku: "OIL-CAN-5", quantity: 2 }] }, ali);
    const first = (await ask(ali, "clear_order_draft", {})).result!;
    expect(first.resultType).toBe("input_required");
    expect(Object.keys(first.inputRequests!.confirm!.params.requestedSchema.properties)).toEqual(["confirm"]);
    expect((await answer(ali, "clear_order_draft", {}, first.requestState!, { confirm: false })).result!.isError).toBe(true);
    expect((await answer(ali, "clear_order_draft", {}, first.requestState!, { confirm: true })).result!.structuredContent).toEqual({ cleared: true });
  });

  it("adding a NEW policy document asks nothing; replacing one asks for its id", async () => {
    const add = (await ask(admin, "add_policy_document", { document_id: "fresh", content: "# Fresh\n1. A brand new rule." })).result!;
    expect(add.resultType).not.toBe("input_required");
    expect(add.isError).toBeFalsy();
    const replace = (await ask(admin, "add_policy_document", { document_id: "fresh", content: "# Fresh\n1. A replacement rule." })).result!;
    expect(replace.resultType).toBe("input_required");
    expect(replace.inputRequests!.confirm!.params.message).toContain("type: fresh");
  });
});
