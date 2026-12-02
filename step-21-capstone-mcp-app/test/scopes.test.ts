// Step 16, prompt 3: tokens and permissions. What must hold:
// - the protected resource metadata advertises the three stockroom scopes;
// - a token without a tool's scope gets HTTP 403 insufficient_scope naming
//   exactly the missing scope, before the tool runs;
// - resource reads need theirs too (the Tasks and Events extensions were
//   removed in step 21);
// - scope and role are independent guards: a member whose client holds
//   stockroom:admin is still refused by the role check;
// - a web page from an Origin we don't allow gets 403 before the token is
//   even looked at; no Origin, claude.ai and chatgpt.com are fine;
// - no outgoing request ever carries the user's token (no passthrough).
import { exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callTool, rpc } from "./helpers";
import { joinCompany, newUser, tokenFor, type TestUser } from "./users";
import { METHOD_SCOPES, scopeForTool, SCOPES } from "../src/platform/scopes";
import { withDefaultScopes } from "../src/platform/auth/default-scopes";
import { ADMIN_TOOLS } from "../src/inventory/register";

// A raw POST to /mcp, so we can see the HTTP status and headers.
function post(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
    }),
  );
}
const withScopes = async (user: TestUser, scope: string): Promise<TestUser> => ({ ...user, token: await tokenFor(user.userId, user.orgId, { scope }) });
const call = (user: TestUser, method: string, params: Record<string, unknown>) =>
  post({ method, params }, { authorization: `Bearer ${user.token}` });

let admin: TestUser;
beforeEach(async () => {
  admin = await newUser("scopes-admin");
});
afterEach(() => vi.restoreAllMocks());

describe("the scopes the server announces", () => {
  it("protected resource metadata lists stockroom:read, write and admin (not the sign-in scopes)", async () => {
    const response = await exports.default.fetch("http://localhost:8787/.well-known/oauth-protected-resource/mcp");
    const metadata = (await response.json()) as { scopes_supported?: string[] };
    expect(metadata.scopes_supported).toEqual(["stockroom:read", "stockroom:write", "stockroom:admin"]);
  });

  it("every tool maps to one scope, and every admin tool really exists", async () => {
    const { result } = await rpc<{ tools: { name: string; annotations?: { readOnlyHint?: boolean } }[] }>("tools/list", {}, admin);
    const names = new Set(result!.tools.map((t) => t.name));
    for (const name of ADMIN_TOOLS) expect(names, name).toContain(name);
    for (const tool of result!.tools) expect(Object.values(SCOPES)).toContain(scopeForTool(tool.name, tool.annotations, ADMIN_TOOLS));
  });
});

describe("a token without the tool's scope", () => {
  it("read-only token: reads work, a write is 403 insufficient_scope naming stockroom:write", async () => {
    const reader = await withScopes(admin, "openid stockroom:read");
    expect((await call(reader, "tools/call", { name: "get_my_plan", arguments: {} })).status).toBe(200);
    // A tool that is neither read-only nor admin needs stockroom:write. Today
    // every write tool the product offers is an admin tool, so the rule is
    // checked directly; the inventory write tools join this test as they land.
    expect(scopeForTool("draft_purchase_order", { readOnlyHint: false }, ADMIN_TOOLS)).toBe(SCOPES.write);
    const write = await call(reader, "tools/call", { name: "invite_member", arguments: { email: "x@example.com" } });
    expect(write.status).toBe(403);
    expect(write.headers.get("www-authenticate")).toMatch(/error="insufficient_scope"/);
    expect(write.headers.get("www-authenticate")).toMatch(/scope="stockroom:admin"/);
  });

  it("write token: an admin tool is 403 naming stockroom:admin, even for an admin", async () => {
    const writer = await withScopes(admin, "openid stockroom:read stockroom:write");
    const response = await call(writer, "tools/call", { name: "remove_member", arguments: { email: "someone@example.com" } });
    expect(response.status).toBe(403);
    expect(response.headers.get("www-authenticate")).toMatch(/scope="stockroom:admin"/);
  });

  it("the refused write never ran: nothing was spent from the write limit", async () => {
    const reader = await withScopes(admin, "openid stockroom:read");
    for (let i = 0; i < 15; i++) await call(reader, "tools/call", { name: "invite_member", arguments: { email: `refused-${i}@example.com` } });
    // 15 refused calls later, a full token still has its whole minute of 20.
    for (let i = 0; i < 20; i++) expect((await callTool("invite_member", { email: `allowed-${i}@example.com` }, admin)).result?.isError, `write ${i}`).not.toBe(true);
  });

  it("no stockroom scope at all (a token from before step 16): every tool call is 403", async () => {
    const legacy = await withScopes(admin, "openid offline_access");
    expect((await call(legacy, "tools/call", { name: "get_my_plan", arguments: {} })).status).toBe(403);
  });
});

describe("methods that are not tools", () => {
  it("the non-tool methods with a scope: resources/read and the Tasks methods", () => {
    expect(METHOD_SCOPES).toEqual({ "resources/read": SCOPES.read, "tasks/get": SCOPES.admin, "tasks/update": SCOPES.admin, "tasks/cancel": SCOPES.admin });
  });

  it("the Tasks methods need stockroom:admin, like the import tools (Codex round 2)", async () => {
    const readWrite = await withScopes(admin, "openid stockroom:read stockroom:write");
    for (const method of ["tasks/get", "tasks/cancel", "tasks/update"]) {
      const res = await call(readWrite, method, { taskId: "imp-1" });
      expect(res.status, method).toBe(403);
      expect(res.headers.get("www-authenticate"), method).toMatch(/scope="stockroom:admin"/);
    }
  });

  it("reading a widget needs stockroom:read; listing them needs nothing", async () => {
    const writer = await withScopes(admin, "openid stockroom:write");
    const { result } = await rpc<{ resources: { uri: string }[] }>("resources/list", {}, writer);
    expect(result!.resources.length).toBeGreaterThan(0);
    const read = await call(writer, "resources/read", { uri: result!.resources[0]!.uri });
    expect(read.status).toBe(403);
    expect(read.headers.get("www-authenticate")).toMatch(/scope="stockroom:read"/);
  });
});

describe("two guards: scope and role", () => {
  it("a member whose client holds stockroom:admin is still refused by the role check", async () => {
    const member = await joinCompany(await newUser("scopes-member"), admin.orgId, "member");
    const reply = await callTool("list_company_members", {}, member);
    expect(reply.result).toMatchObject({ isError: true });
    expect(reply.result!.content[0]!.text).toMatch(/Permission denied \(403\)/);
  });
});

describe("which web pages may call /mcp", () => {
  it("an Origin we don't allow is 403 before the token is looked at", async () => {
    const response = await post({ method: "tools/list", params: {} }, { origin: "https://evil.example" });
    expect(response.status).toBe(403);
    // Not 401: the page doesn't even learn that a token would be needed.
    expect(response.headers.get("www-authenticate")).toBeNull();
  });

  it("no Origin (server to server), claude.ai and chatgpt.com are allowed", async () => {
    for (const origin of [undefined, "https://claude.ai", "https://chatgpt.com"]) {
      const response = await post({ method: "tools/list", params: {} }, { authorization: `Bearer ${admin.token}`, ...(origin && { origin }) });
      expect(response.status, origin ?? "no origin").toBe(200);
    }
  });

  it("a look-alike host is not allowed", async () => {
    for (const origin of ["https://claude.ai.evil.example", "https://evilchatgpt.com", "null"]) {
      expect((await post({ method: "tools/list", params: {} }, { authorization: `Bearer ${admin.token}`, origin })).status, origin).toBe(403);
    }
  });
});

// "No token passthrough" (the server never forwards the user's token) was
// proven on the sales assistant's webhooks, its only outgoing requests. The
// inventory server makes none yet besides Stripe's; that test returns with
// any feature that calls out (SECURITY.md is rewritten in Prompt I).

// Step 16, after the live test: ChatGPT asks only for the sign-in scopes.
describe("clients that ask for no Stockroom scope", () => {
  const authorize = (scope: string | null, method = "GET") => {
    const url = new URL("https://example.com/api/auth/oauth2/authorize?client_id=https%3A%2F%2Fchatgpt.com%2Foauth%2Fclient.json&response_type=code");
    if (scope !== null) url.searchParams.set("scope", scope);
    return new Request(url, { method });
  };
  const scopeOf = (r: Request) => new URL(r.url).searchParams.get("scope");

  it("get the three proposed on our consent page (added to the request before Better Auth sees it)", () => {
    expect(scopeOf(withDefaultScopes(authorize("openid email profile offline_access")))).toBe(
      "openid email profile offline_access stockroom:read stockroom:write stockroom:admin",
    );
    expect(scopeOf(withDefaultScopes(authorize(null)))).toBe("stockroom:read stockroom:write stockroom:admin");
  });

  it("a client that asks for some Stockroom scopes gets exactly what it asked; other paths and POSTs are untouched", () => {
    expect(scopeOf(withDefaultScopes(authorize("openid stockroom:read")))).toBe("openid stockroom:read");
    const post = authorize("openid", "POST");
    expect(withDefaultScopes(post)).toBe(post);
    const other = new Request("https://example.com/api/auth/oauth2/token?scope=openid");
    expect(withDefaultScopes(other)).toBe(other);
  });

  it("the 401 names the scopes to ask for (the first place the spec tells clients to look)", async () => {
    const response = await post({ method: "tools/list", params: {} });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toMatch(/scope="stockroom:read stockroom:write stockroom:admin"/);
  });
});
