// The fixes from the security review (prompt 8).
import { exports } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { allowedClientMetadataUrl, fetchAllowedClientMetadata } from "../src/platform/auth/client-allowlist";

describe("client allowlist", () => {
  it("accepts only /oauth/ documents on claude.ai and chatgpt.com", () => {
    expect(allowedClientMetadataUrl("https://chatgpt.com/oauth/client.json")).toBe(true);
    expect(allowedClientMetadataUrl("https://claude.ai/oauth/claude-code-client-metadata")).toBe(true);
    expect(allowedClientMetadataUrl("https://chatgpt.com/share/abc")).toBe(false);
    expect(allowedClientMetadataUrl("https://claude.ai/oauth/../share/x")).toBe(false);
    expect(allowedClientMetadataUrl("http://chatgpt.com/oauth/client.json")).toBe(false);
    expect(allowedClientMetadataUrl("https://chatgpt.com.evil.example/oauth/client.json")).toBe(false);
    expect(allowedClientMetadataUrl("https://chatgpt.com:8443/oauth/client.json")).toBe(false);
  });
});

describe("auth API", () => {
  it("has no /token route (session JWTs are off)", async () => {
    const response = await exports.default.fetch("http://localhost:8787/api/auth/token");
    expect(response.status).toBe(404);
  });

  it("allows 5 sign-in attempts a minute per IP, then answers 429", async () => {
    const attempt = () =>
      exports.default.fetch(
        new Request("http://localhost:8787/api/auth/sign-in/email", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "http://localhost:8787",
            "cf-connecting-ip": "203.0.113.7",
          },
          body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password-123" }),
        }),
      );
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await attempt()).status);
    expect(statuses.slice(0, 5)).not.toContain(429);
    expect(statuses[5]).toBe(429);
  });
});

describe("client metadata fetch", () => {
  afterEach(() => vi.restoreAllMocks());

  // Found live on 2026-11-29: ChatGPT's sign-in failed 5 minutes after the
  // first one, when Better Auth re-checked the cached document and got 304.
  it("passes a 304 Not Modified through, so a cached document can be re-checked", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 304 }));
    const response = await fetchAllowedClientMetadata("https://chatgpt.com/oauth/client.json", { headers: { "If-None-Match": 'W/"x"' } });
    expect(response.status).toBe(304);
  });

  it("still refuses a real redirect, which could lead to a host we never approved", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 302, headers: { location: "https://evil.example/client.json" } }));
    await expect(fetchAllowedClientMetadata("https://chatgpt.com/oauth/client.json")).rejects.toThrow("redirects are not followed");
  });
});
