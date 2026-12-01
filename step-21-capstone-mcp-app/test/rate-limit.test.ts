// Step 21: the per-person write limit (src/platform/rate-limit.ts), on the
// Workers rate-limit binding WRITE_CALLS. test/audit.test.ts proves the limit
// end to end through /mcp (20 writes, then 429); these check the wrapper's
// own rules without a client.
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { limitWrites, writeLimitKey, type Limiter } from "../src/platform/rate-limit";
import type { TenantContext } from "../src/platform/tenant";

const tenant = (orgId: string, userId: string): TenantContext => ({ orgId, userId, role: "admin", tier: "shared", requestId: "r" });

// A stand-in McpServer that only records what is registered.
function fakeServer() {
  const tools = new Map<string, (...args: never[]) => Promise<unknown>>();
  const server = { registerTool: (name: string, _config: unknown, handler: (...args: never[]) => Promise<unknown>) => void tools.set(name, handler) };
  return { server: server as unknown as McpServer, tools };
}

describe("the write limit", () => {
  it("is keyed by the verified company and person: org:<orgId>:user:<userId>", () => {
    expect(writeLimitKey({ orgId: "org1", userId: "u1" })).toBe("org:org1:user:u1");
  });

  it("wraps write tools, never read-only ones", async () => {
    const limiter: Limiter = { limit: vi.fn(async () => ({ success: true })) };
    const { server, tools } = fakeServer();
    limitWrites(server, tenant("o", "u"), limiter);
    server.registerTool("read_it", { annotations: { readOnlyHint: true } } as never, (async () => "read") as never);
    server.registerTool("write_it", { annotations: { readOnlyHint: false } } as never, (async () => "written") as never);
    expect(await tools.get("read_it")!()).toBe("read");
    expect(limiter.limit).not.toHaveBeenCalled();
    expect(await tools.get("write_it")!()).toBe("written");
    expect(limiter.limit).toHaveBeenCalledWith({ key: "org:o:user:u" });
  });

  it("refuses with 429 and never runs the tool once the binding says no", async () => {
    const run = vi.fn(async () => "written");
    const { server, tools } = fakeServer();
    limitWrites(server, tenant("o", "u"), { limit: async () => ({ success: false }) });
    server.registerTool("write_it", {} as never, run as never);
    const reply = (await tools.get("write_it")!()) as { isError: boolean; content: { text: string }[] };
    expect(reply.isError).toBe(true);
    expect(reply.content[0]!.text).toMatch(/^Rate limit reached \(429\)/);
    expect(run).not.toHaveBeenCalled();
  });

  it("fails closed: if the limit can't be checked, nothing is written", async () => {
    const run = vi.fn(async () => "written");
    const { server, tools } = fakeServer();
    limitWrites(server, tenant("o", "u"), { limit: async () => { throw new Error("binding down"); } });
    server.registerTool("write_it", {} as never, run as never);
    const reply = (await tools.get("write_it")!()) as { isError: boolean; content: { text: string }[] };
    expect(reply.isError).toBe(true);
    expect(reply.content[0]!.text).toMatch(/could not be checked/);
    expect(run).not.toHaveBeenCalled();
  });

  it("uses the real WRITE_CALLS binding: 20 a minute for one key, a different key is separate", async () => {
    const key = `org:limit-${crypto.randomUUID()}:user:u`;
    const results: boolean[] = [];
    for (let i = 0; i < 21; i++) results.push((await env.WRITE_CALLS.limit({ key })).success);
    expect(results.filter(Boolean).length).toBe(20);
    expect(results[20]).toBe(false);
    expect((await env.WRITE_CALLS.limit({ key: `${key}-other` })).success).toBe(true);
  });
});
