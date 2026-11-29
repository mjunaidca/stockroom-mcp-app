import { exports, env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { rpc } from "./helpers";
import { newUser, tokenFor } from "./users";

// A raw tools/list call with whatever Authorization header we choose.
function callMcp(authorization?: string) {
  return exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...(authorization && { authorization }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
  );
}

describe("/mcp requires a token", () => {
  it("answers 401 with the discovery link when there is no token", async () => {
    const response = await callMcp();
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      'resource_metadata="http://localhost:8787/.well-known/oauth-protected-resource/mcp"',
    );
  });

  it("answers 401 for a token that is not ours", async () => {
    const response = await callMcp("Bearer not.a.token");
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("refuses our own token when it was minted for another server", async () => {
    const user = await newUser("aud");
    const token = await tokenFor(user.userId, user.orgId, { aud: "https://other-server.example/mcp" });
    expect((await callMcp(`Bearer ${token}`)).status).toBe(401);
  });

  it("refuses an expired token", async () => {
    const user = await newUser("exp");
    const past = Math.floor(Date.now() / 1000) - 60;
    const token = await tokenFor(user.userId, user.orgId, { iat: past - 3600, exp: past });
    expect((await callMcp(`Bearer ${token}`)).status).toBe(401);
  });

  it("serves a valid token", async () => {
    const user = await newUser("ok");
    const reply = await rpc<{ tools: unknown[] }>("tools/list", {}, user);
    expect(reply.result?.tools.length).toBeGreaterThan(0);
  });

  it("refuses a valid token once the user is removed from its company (403)", async () => {
    const user = await newUser("removed");
    await env.DB.prepare(`DELETE FROM "member" WHERE "userId" = ?`).bind(user.userId).run();
    const response = await callMcp(`Bearer ${user.token}`);
    expect(response.status).toBe(403);
  });
});

describe("the discovery documents", () => {
  it("point clients at our auth server and say we take CIMD, not DCR", async () => {
    const resource = await (
      await exports.default.fetch("http://localhost:8787/.well-known/oauth-protected-resource/mcp")
    ).json<{ resource: string; authorization_servers: string[] }>();
    expect(resource.resource).toBe("http://localhost:8787/mcp");
    expect(resource.authorization_servers).toEqual(["http://localhost:8787/api/auth"]);

    const server = await (
      await exports.default.fetch("http://localhost:8787/.well-known/oauth-authorization-server/api/auth")
    ).json<Record<string, unknown>>();
    expect(server.client_id_metadata_document_supported).toBe(true);
    expect(server.registration_endpoint).toBeUndefined();
    expect(server.code_challenge_methods_supported).toEqual(["S256"]);
    expect(server.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
  });
});
