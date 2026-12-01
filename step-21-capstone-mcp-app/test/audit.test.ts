// Step 16, prompt 6 (Step 21: rebuilt on the platform tools, after the sales
// tools were removed): audit log, rate limits, secrets. What must hold:
// - every change, admin action and refusal leaves one audit row with who,
//   which tool, the outcome and the argument NAMES, never their values;
// - the audit log is per company and append-only for the Worker;
// - a script hammering a write tool gets 429 after 20 a minute;
// - no secret or token appears in any log line or tool result during a full flow.
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { callConfirmed, callTool, type ToolResult } from "./helpers";
import { asConnector, withTestDb } from "./db";
import { joinCompany, newUser, type TestUser } from "./users";
import { outcomeOf } from "../src/platform/audit";
import { rateLimited } from "../src/platform/rate-limit";

let admin: TestUser;
let ali: TestUser;
beforeEach(async () => {
  admin = await newUser("audit-admin");
  ali = await joinCompany(await newUser("audit-ali"), admin.orgId, "member");
});

const rows = (orgId: string) =>
  withTestDb(async (db) => (await db.query<{ user_id: string; tool: string; outcome: string; arg_names: string[] }>("SELECT user_id, tool, outcome, arg_names FROM audit_log WHERE org_id = $1 ORDER BY id", [orgId])).rows);

describe("the audit log", () => {
  it("records the question, the confirmed removal and a member's refusal, with argument names only", async () => {
    await callConfirmed("remove_member", { email: ali.email }, admin);
    const member = await joinCompany(await newUser("audit-bilal"), admin.orgId, "member");
    await callTool("update_company_settings", { approval_limit: 1000 }, member);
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
    await callTool("get_my_plan", {}, ali);
    await callTool("list_company_members", {}, admin);
    expect((await rows(admin.orgId)).map((r) => r.tool)).toEqual(["list_company_members"]);
  });

  it("is per company: as another company, the connector sees none of it", async () => {
    await callConfirmed("remove_member", { email: ali.email }, admin);
    const other = await newUser("audit-other");
    const seen = await asConnector(async (db) => {
      await db.query("BEGIN");
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [other.orgId]);
      const { rows: r } = await db.query("SELECT org_id FROM audit_log");
      await db.query("ROLLBACK");
      return r;
    });
    expect(seen).toEqual([]);
  });

  it("is append-only for the Worker's database role: UPDATE and DELETE are refused", async () => {
    await callTool("list_company_members", {}, admin);
    await asConnector(async (db) => {
      await db.query("BEGIN");
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [admin.orgId]);
      const update = await db.query("UPDATE audit_log SET outcome = 'ok'").then(() => null, (e: { code?: string }) => e.code);
      expect(update).toBe("42501"); // insufficient_privilege
      await db.query("ROLLBACK");
      await db.query("BEGIN");
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [admin.orgId]);
      const remove = await db.query("DELETE FROM audit_log").then(() => null, (e: { code?: string }) => e.code);
      expect(remove).toBe("42501");
      await db.query("ROLLBACK");
    });
  });

  it("names each outcome from the replies our own helpers write (pinned, so a changed phrase fails here)", () => {
    const text = (t: string) => ({ isError: true, content: [{ type: "text", text: t }] });
    expect(outcomeOf({ content: [] })).toBe("ok");
    expect(outcomeOf({ resultType: "input_required" })).toBe("confirmation_asked");
    expect(outcomeOf(rateLimited())).toBe("rate_limited");
    expect(outcomeOf(text("Permission denied (403): only company admins can x"))).toBe("forbidden");
    expect(outcomeOf(text("Not done yet: this needs the user's confirmation. ..."))).toBe("confirmation_asked");
    expect(outcomeOf(text("What was entered did not match. Nothing was changed."))).toBe("confirmation_refused");
    expect(outcomeOf(text("The database could not be reached just now."))).toBe("error");
  });
});

describe("rate limits", () => {
  it("writes: 20 a minute per person, then 429, nothing changed, and the refusal is audited", async () => {
    const replies: ToolResult[] = [];
    for (let i = 0; i < 21; i++) replies.push((await callTool("invite_member", { email: `flood-${i}@example.com` }, admin)).result!);
    expect(replies.slice(0, 20).every((r) => !r.isError)).toBe(true);
    expect(replies[20]!.isError).toBe(true);
    expect(replies[20]!.content[0]!.text).toMatch(/^Rate limit reached \(429\): one person may make at most 20 changes a minute/);
    // Nothing was done: no 21st invitation.
    const { results } = await env.DB.prepare(`SELECT count(*) AS n FROM "invitation" WHERE "organizationId" = ? AND "email" = ?`).bind(admin.orgId, "flood-20@example.com").all<{ n: number }>();
    expect(results[0]!.n).toBe(0);
    expect((await rows(admin.orgId)).at(-1)).toMatchObject({ tool: "invite_member", outcome: "rate_limited" });
    // Per person: a colleague in the same company still has their own minute.
    const colleague = await joinCompany(await newUser("audit-colleague"), admin.orgId, "admin");
    expect((await callTool("invite_member", { email: "colleague-invite@example.com" }, colleague)).result!.isError).toBeFalsy();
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
  it("a full flow (settings, invitation, confirmation, refusals) prints no secret or token in any log line or reply", async () => {
    const printed: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void printed.push(args.map(String).join(" ")));
    }
    const replies: string[] = [];
    const keep = (r: unknown) => void replies.push(JSON.stringify(r));
    try {
      keep(await callConfirmed("update_company_settings", { approval_limit: 4000 }, admin));
      keep(await callTool("invite_member", { email: "new-hire@example.com" }, admin));
      keep(await callConfirmed("remove_member", { email: ali.email }, admin));
      const member = await joinCompany(await newUser("secrets-member"), admin.orgId, "member");
      keep(await callTool("remove_member", { email: admin.email }, member)); // refused: not an admin
      keep(await callTool("get_my_plan", {}, member));
      const secrets = [env.BETTER_AUTH_SECRET, env.CONFIRM_KEY, admin.token, ali.token, member.token];
      for (const secret of secrets) {
        for (const line of [...printed, ...replies]) expect(line.includes(secret), line.slice(0, 120)).toBe(false);
      }
      expect(printed.length).toBeGreaterThan(0); // the flow did log things
    } finally {
      vi.restoreAllMocks();
    }
  });
});
