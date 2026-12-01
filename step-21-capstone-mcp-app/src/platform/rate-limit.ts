// The per-person write limit, applied to every tool that changes something,
// in ONE place: createServer calls limitWrites(server, tenant) before any
// tool is registered, and from then on registerTool wraps the handler of
// every tool not marked readOnlyHint: true, so the check runs first and no
// new write tool can forget it.
//
// Step 21: the sales assistant kept this bucket in a per-user Durable Object
// (UserState), which also held the order draft. Stockroom Inventory has no
// per-user state (a PO draft is a row in Postgres, SPEC.md 3.3), so a whole
// Durable Object for one counter isn't worth it. Cloudflare's rate-limiting
// binding (WRITE_CALLS in wrangler.jsonc: 20 a minute) does the job. Its
// counters live per Cloudflare location, so it is approximate: right for
// "stop a runaway script", not for billing.
//
// The key is built from the VERIFIED company and user, never tool input:
// org:<orgId>:user:<userId>, so one person's script can't spend another
// person's (or another company's) writes.
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { logEvent, tenantObjectName, type TenantContext } from "./tenant";

export const WRITES_PER_MINUTE = 20;

// The part of the binding we use; tests can pass a failing one.
export type Limiter = Pick<RateLimit, "limit">;

type ToolResult = { content: { type: "text"; text: string }[]; isError: true };

export function rateLimited(): ToolResult {
  return {
    content: [
      {
        type: "text",
        text:
          `Rate limit reached (429): one person may make at most ${WRITES_PER_MINUTE} changes a minute. Nothing was changed. ` +
          "Wait a minute, then make the same call again. Read-only tools are not limited.",
      },
    ],
    isError: true,
  };
}

export const writeLimitKey = (tenant: Pick<TenantContext, "orgId" | "userId">) => tenantObjectName(tenant, "user");

export function limitWrites(server: McpServer, tenant: TenantContext, limiter: Limiter = env.WRITE_CALLS): void {
  const register = server.registerTool.bind(server);
  // The SDK's registerTool is generic over each tool's schemas; we only add a
  // check in front of the handler and pass every argument through unchanged,
  // so a loose signature here loses nothing the tools themselves declare.
  const wrapped = (name: string, config: { annotations?: { readOnlyHint?: boolean } }, handler: (...args: never[]) => unknown) => {
    if (config.annotations?.readOnlyHint === true) return register(name, config as never, handler as never);
    const guarded = async (...args: never[]) => {
      let allowed: boolean;
      try {
        allowed = (await limiter.limit({ key: writeLimitKey(tenant) })).success;
      } catch (error) {
        // Fail closed: if the limit can't be checked, nothing is written.
        // A limiter that switches itself off when its store hiccups is
        // exactly when a runaway script gets through.
        logEvent(tenant, "write_limit_failed", { tool: name, kind: error instanceof Error ? error.name : "unknown" });
        return { content: [{ type: "text", text: "This change could not be checked against your rate limit just now. Nothing was changed. Try again in a moment." }], isError: true };
      }
      if (!allowed) {
        logEvent(tenant, "rate_limited", { tool: name, scope: "writes" });
        return rateLimited();
      }
      return handler(...args);
    };
    return register(name, config as never, guarded as never);
  };
  server.registerTool = wrapped as typeof server.registerTool;
}
