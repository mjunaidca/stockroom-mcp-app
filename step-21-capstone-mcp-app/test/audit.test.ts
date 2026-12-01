// Step 16, prompt 6: audit log, rate limits, secrets. What must hold:
// - every change, admin action and refusal leaves one audit row with who,
//   which tool, the outcome and the argument NAMES, never their values;
// - the audit log is per company and append-only for the Worker;
// - list_audit_log answers "who removed Ali?" for admins only;
// - a script hammering the AI search gets 429 after 30 a minute;
// - no secret, token or webhook secret appears in any log line or tool
//   result during a full flow.
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callConfirmed, callTool, modernRpc, refillWrites, type ToolResult } from "./helpers";
import { seedCompany, withTestDb } from "./sales-db";
import { joinCompany, newUser, type TestUser } from "./users";
import { outcomeOf } from "../src/platform/audit";
import { rateLimited } from "../src/sales/write-limit";
import { deliver, fanOut, type EventMessage } from "../src/sales/webhooks";
import { captureQueue, ORDER, receiver } from "./event-helpers";

let admin: TestUser;
let ali: TestUser;
beforeEach(async () => {
  admin = await newUser("audit-admin");
  ali = await joinCompany(await newUser("audit-ali"), admin.orgId, "member");
  await refillWrites(admin, ali);
});

const rows = (orgId: string) =>
  withTestDb(async (db) => (await db.query<{ user_id: string; tool: string; outcome: string; arg_names: string[] }>("SELECT user_id, tool, outcome, arg_names FROM audit_log WHERE org_id = $1 ORDER BY id", [orgId])).rows);

describe("the audit log", () => {
  it("records the question, the confirmed removal and a member's refusal, with argument names only", async () => {
    await callConfirmed("remove_member", { email: ali.email }, admin);
    const member = await joinCompany(await newUser("audit-bilal"), admin.orgId, "member");
    await callTool("update_company_settings", { currency: "USD" }, member);
    const log = await rows(admin.orgId);
    expect(log.map((r) => [r.tool, r.outcome])).toEqual([
      ["remove_member", "confirmation_asked"],
      ["remove_member", "ok"],
      ["update_company_settings", "forbidden"],
    ]);
    expect(log[1]!.user_id).toBe(admin.userId);
    expect(log[1]!.arg_names).toEqual(["confirm_text", "confirmation_code", "email"]);
    // Never the values: not the email, not the sealed code.
    expect(JSON.stringify(log)).not.toContain(ali.email);
    expect(JSON.stringify(log)).not.toContain("v1.");
  });

  it("plain reads by members are not recorded; admin-only reads are", async () => {
    await callTool("view_order_draft", {}, ali);
    await callTool("list_company_members", {}, admin);
    expect((await rows(admin.orgId)).map((r) => r.tool)).toEqual(["list_company_members"]);
  });

  it("list_audit_log answers 'who removed Ali?' for an admin, by email, and refuses a member", async () => {
    await callConfirmed("remove_member", { email: ali.email }, admin);
    const reply = (await callTool("list_audit_log", { tool: "remove_member", outcome: "ok" }, admin)).result!;
    expect(reply.structuredContent!.entries).toEqual([
      expect.objectContaining({ who: admin.email, tool: "remove_member", outcome: "ok", arguments: ["confirm_text", "confirmation_code", "email"] }),
    ]);
    const member = await joinCompany(await newUser("audit-member"), admin.orgId, "member");
    expect((await callTool("list_audit_log", {}, member)).result!.content[0]!.text).toMatch(/Permission denied \(403\)/);
  });

  it("is per company: another company's admin sees none of it", async () => {
    await callConfirmed("remove_member", { email: ali.email }, admin);
    const other = await newUser("audit-other");
    const theirs = (await callTool("list_audit_log", {}, other)).result!.structuredContent!.entries as { who: string }[];
    expect(theirs.every((e) => e.who === other.email)).toBe(true);
  });

  it("is append-only for the Worker's database role: UPDATE and DELETE are refused", async () => {
    await callTool("list_company_members", {}, admin);
    const connector = new (await import("pg")).Client({ connectionString: env.HYPERDRIVE.connectionString });
    connector.on("error", () => {}); // a closed socket at the end is not a test failure
    await connector.connect();
    try {
      await connector.query("BEGIN");
      await connector.query("SELECT set_config('app.tenant_id', $1, true)", [admin.orgId]);
      const update = await connector.query("UPDATE audit_log SET outcome = 'ok'").then(() => null, (e: { code?: string }) => e.code);
      expect(update).toBe("42501"); // insufficient_privilege
      await connector.query("ROLLBACK");
      await connector.query("BEGIN");
      await connector.query("SELECT set_config('app.tenant_id', $1, true)", [admin.orgId]);
      const remove = await connector.query("DELETE FROM audit_log").then(() => null, (e: { code?: string }) => e.code);
      expect(remove).toBe("42501");
      await connector.query("ROLLBACK");
    } finally {
      await connector.end();
    }
  });

  it("names each outcome from the replies our own helpers write (pinned, so a changed phrase fails here)", () => {
    const text = (t: string) => ({ isError: true, content: [{ type: "text", text: t }] });
    expect(outcomeOf({ content: [] })).toBe("ok");
    expect(outcomeOf({ resultType: "input_required" })).toBe("confirmation_asked");
    expect(outcomeOf(rateLimited(5))).toBe("rate_limited");
    expect(outcomeOf(text("Permission denied (403): only company admins can x"))).toBe("forbidden");
    expect(outcomeOf(text("Not done yet: this needs the user's confirmation. ..."))).toBe("confirmation_asked");
    expect(outcomeOf(text("What was entered did not match. Nothing was changed."))).toBe("confirmation_refused");
    expect(outcomeOf(text("The sales database could not be reached just now."))).toBe("error");
  });
});

describe("rate limits", () => {
  it("the AI search: 30 a minute per person, then 429 with a wait, and nothing searched", async () => {
    await seedCompany(admin.orgId);
    const replies: ToolResult[] = [];
    for (let i = 0; i < 31; i++) replies.push((await callTool("find_products", { description: "cooking oil" }, admin)).result!);
    expect(replies.slice(0, 30).every((r) => !r.content[0]!.text.startsWith("Rate limit reached"))).toBe(true);
    expect(replies[30]!.isError).toBe(true);
    expect(replies[30]!.content[0]!.text).toMatch(/^Rate limit reached \(429\): at most 30 searches a minute/);
    // Per person: a colleague can still search.
    expect((await callTool("find_products", { description: "cooking oil" }, ali)).result!.content[0]!.text).not.toMatch(/Rate limit/);
  });

  it("every /mcp call: past the per-person ceiling the answer is HTTP 429 with Retry-After", async () => {
    // 300 real calls would make the test slow; pretend the counter is full.
    vi.spyOn(env.MCP_CALLS, "limit").mockResolvedValue({ success: false });
    const response = await import("cloudflare:workers").then(({ exports }) =>
      exports.default.fetch(
        new Request("https://example.com/mcp", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${admin.token}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
        }),
      ),
    );
    vi.restoreAllMocks();
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
  });
});

describe("secrets stay secret", () => {
  it("a full flow (order, webhook, confirmation, refusals) prints no secret, token or webhook secret in any log line or reply", async () => {
    await seedCompany(admin.orgId);
    const printed: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void printed.push(args.map(String).join(" ")));
    }
    const replies: string[] = [];
    const keep = (r: unknown) => void replies.push(JSON.stringify(r));
    try {
      const sent: EventMessage[] = captureQueue();
      const hook = receiver();
      keep(await modernRpc("events/subscribe", { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: hook.url, secret: hook.secret }, cursor: null }, admin));
      keep(await callTool("create_order", ORDER, admin));
      while (sent.length) {
        const body = sent.shift()!;
        if (body.kind === "fanout") await fanOut(body, async (m) => void sent.push(...m));
        else await deliver(body);
      }
      keep(await callConfirmed("remove_member", { email: ali.email }, admin));
      const member = await joinCompany(await newUser("secrets-member"), admin.orgId, "member");
      keep(await callTool("remove_member", { email: admin.email }, member)); // refused: not an admin
      keep(await callTool("list_audit_log", {}, admin));
      const secrets = [env.BETTER_AUTH_SECRET, env.CONFIRM_KEY, env.WEBHOOK_SEAL_KEY, admin.token, ali.token, member.token, hook.secret];
      for (const secret of secrets) {
        for (const line of [...printed, ...replies]) expect(line.includes(secret), line.slice(0, 120)).toBe(false);
      }
      expect(printed.length).toBeGreaterThan(0); // the flow did log things
    } finally {
      vi.restoreAllMocks();
    }
  });
});
