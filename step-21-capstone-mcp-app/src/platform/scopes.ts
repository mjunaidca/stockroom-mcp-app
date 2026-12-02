// Step 16: what a connected CLIENT may do (OAuth scopes), checked before any
// tool, resource or extension method runs.
//
// Two guards, checked independently (book lesson 18.4):
//   - the scope: what this client was allowed at consent (in the token);
//   - the role: what this person may do in this company (read fresh from D1
//     on every request, src/platform/tenant.ts).
// A call runs only if both say yes. A member whose client holds
// stockroom:admin is still refused by the role check; an admin whose client
// only holds stockroom:read can't write.
//
// Better Auth issues the scopes (src/platform/auth/options.ts lists them, the consent
// page shows them, the token carries the granted ones). This file enforces
// them. A call without the scope gets HTTP 403 with
//   WWW-Authenticate: Bearer error="insufficient_scope", scope="stockroom:write"
// so the client knows exactly which scope to ask the user for (step-up).
import { requireScopes, type McpServer } from "@modelcontextprotocol/server";

export const SCOPES = {
  read: "stockroom:read",
  write: "stockroom:write",
  admin: "stockroom:admin",
} as const;
export type Scope = (typeof SCOPES)[keyof typeof SCOPES];

// Which tools are admin tools is the PRODUCT's decision (it registers them),
// so the composition root passes the list in (src/index.ts); the platform
// holds no product tool names (test/boundary.test.ts). Admin tools' own code
// also checks the role; the scope is the client-side guard.
export type AdminTools = ReadonlySet<string>;

// One rule for every tool, so a new tool can't be added without a scope:
// admin tools need admin, read-only tools need read, everything else write.
export function scopeForTool(name: string, annotations: { readOnlyHint?: boolean } | undefined, adminTools: AdminTools): Scope {
  if (adminTools.has(name)) return SCOPES.admin;
  return annotations?.readOnlyHint === true ? SCOPES.read : SCOPES.write;
}

// Methods that aren't tools. Listing (tools/list, resources/list) needs no
// scope: seeing that a tool exists grants nothing (lesson 20.5). The Tasks
// extension's methods (Step 21: CSV imports run as tasks) need theirs; the
// product's own handlers check the role as well.
export const METHOD_SCOPES: Readonly<Record<string, Scope>> = {
  "resources/read": SCOPES.read,
  // Every task today is an import, and imports are admin tools, so the task
  // methods need the admin scope too (Codex round 2: read/write were enough,
  // so a client never granted admin could follow or cancel an import).
  "tasks/get": SCOPES.admin,
  "tasks/update": SCOPES.admin,
  "tasks/cancel": SCOPES.admin,
};

const challenges = new Map(Object.values(SCOPES).map((scope) => [scope, requireScopes(scope)]));

// Call once in createServer, before any tool is registered (like limitWrites).
export function requireToolScopes(server: McpServer, adminTools: AdminTools): void {
  // 1. Every tool gets its scopeChallenge, which the SDK checks before the
  //    call reaches the tool (and before the write limit spends a token).
  const register = server.registerTool.bind(server);
  const wrapped = (name: string, config: { annotations?: { readOnlyHint?: boolean } }, handler: unknown) =>
    register(name, { ...config, scopeChallenge: challenges.get(scopeForTool(name, config.annotations, adminTools)) } as never, handler as never);
  server.registerTool = wrapped as typeof server.registerTool;

  // 2. Methods that aren't tools. The SDK asks resolveScopeChallenge for
  //    every request; it only knows tools, resources and prompts, so we look
  //    up the method first and fall back to the SDK for the rest.
  //    (resolveScopeChallenge is marked internal in SDK 2.4.0; the test
  //    "extension methods need their scope" fails if it ever stops working.)
  const sdkResolve = server.resolveScopeChallenge;
  server.resolveScopeChallenge = (context) => {
    const scope = METHOD_SCOPES[context.request.method];
    return scope ? challenges.get(scope)!(context) : sdkResolve(context);
  };
}
