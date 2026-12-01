// Step 17: the tool-call log line (src/platform/telemetry.ts). It must be there for
// every call, carry what we need to answer "what happened to this call?",
// and never carry what must not leave the server: argument values, emails,
// names, tokens or secrets.
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callTool } from "./helpers";
import { joinCompany, newUser, type TestUser } from "./users";
import type { ToolCallLine } from "../src/platform/telemetry";

const KEYS = ["argNames", "client", "durationMs", "event", "orgId", "outcome", "requestId", "tool", "userId"];

// Every console line written during a test, with its level.
let lines: { level: string; text: string }[] = [];
beforeEach(() => {
  lines = [];
  for (const level of ["log", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push({ level, text: args.map(String).join(" ") });
    });
  }
});
afterEach(() => vi.restoreAllMocks());

const toolLines = () =>
  lines
    .filter((l) => l.text.startsWith('{"event":"tool_call"'))
    .map((l) => ({ level: l.level, line: JSON.parse(l.text) as ToolCallLine }));

describe("one log line per tool call", () => {
  it("a read: one info line with the company, person, request, time and outcome", async () => {
    const user = await newUser("telemetry-read");
    await callTool("get_company_settings", {}, user);
    const [entry, ...more] = toolLines();
    expect(more).toEqual([]);
    expect(entry!.level).toBe("log");
    expect(Object.keys(entry!.line).sort()).toEqual(KEYS);
    expect(entry!.line).toMatchObject({ event: "tool_call", tool: "get_company_settings", orgId: user.orgId, userId: user.userId, outcome: "ok", argNames: [] });
    expect(entry!.line.requestId).toBeTruthy();
    expect(entry!.line.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("a write: argument names only, never the values", async () => {
    const admin = await newUser("telemetry-write");
    const invited = `telemetry-invitee-${Date.now()}@example.com`;
    await callTool("invite_member", { email: invited, role: "member" }, admin);
    const [entry] = toolLines();
    expect(entry!.line).toMatchObject({ tool: "invite_member", outcome: "ok", argNames: ["email", "role"] });
    // Nothing anywhere in what was logged during the call may carry the
    // values or the caller's identity details.
    const everything = lines.map((l) => l.text).join("\n");
    for (const value of [invited, admin.email, admin.token, env.BETTER_AUTH_SECRET, env.CONFIRM_KEY, env.WEBHOOK_SEAL_KEY]) {
      expect(everything).not.toContain(value);
    }
  });

  it("a refusal: a warn line saying forbidden", async () => {
    const owner = await newUser("telemetry-owner");
    const member: TestUser = await joinCompany(await newUser("telemetry-member"), owner.orgId, "member");
    await callTool("list_company_members", {}, member);
    const [entry] = toolLines();
    expect(entry!.level).toBe("warn");
    expect(entry!.line).toMatchObject({ tool: "list_company_members", orgId: owner.orgId, userId: member.userId, outcome: "forbidden" });
  });

  it("a bad input never reaches the tool, so it logs no tool line (the SDK refuses it first)", async () => {
    const user = await newUser("telemetry-bad");
    await callTool("answer_business_question", { question: "not-a-question" }, user);
    expect(toolLines()).toEqual([]);
  });
});
