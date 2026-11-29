// Who is calling /mcp: turns a verified access token into the user, company
// and role the tools act for. Tools never take these as arguments.
import type { AuthInfo } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { ORG_CLAIM } from "./options";

export type Role = "admin" | "member";

export interface Caller {
  userId: string;
  orgId: string;
  role: Role;
}

// The verified JWT payload, as far as we use it.
export interface AccessTokenClaims {
  sub?: string;
  azp?: string;
  scope?: string;
  exp?: number;
  [ORG_CLAIM]?: unknown;
}

// User and company come from the token (our server signed it, so they can't
// be forged). The role does NOT: it is read from the member table on every
// request, so removing or demoting someone takes effect on their next call,
// not when their token expires. Returns null when they are no longer a member.
export async function resolveCaller(claims: AccessTokenClaims): Promise<Caller | null> {
  const userId = claims.sub;
  const orgId = claims[ORG_CLAIM];
  if (!userId || typeof orgId !== "string") return null;
  const row = await env.DB.prepare(
    `SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ?`,
  )
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) return null;
  // Better Auth stores roles as text (a member can even hold several,
  // comma-separated). Anything other than admin counts as a plain member.
  const role: Role = row.role.split(",").includes("admin") ? "admin" : "member";
  return { userId, orgId, role };
}

// The MCP SDK passes AuthInfo through to every handler as ctx.http.authInfo
// (and to the server factory); we carry the caller in its `extra` field.
export function toAuthInfo(token: string, claims: AccessTokenClaims, caller: Caller): AuthInfo {
  return {
    token,
    clientId: claims.azp ?? "unknown",
    scopes: claims.scope?.split(" ") ?? [],
    expiresAt: claims.exp,
    extra: { caller },
  };
}

export function callerFrom(authInfo: AuthInfo | undefined): Caller {
  const caller = authInfo?.extra?.caller as Caller | undefined;
  // Unreachable through /mcp (the auth check runs first); a loud failure is
  // safer than a tool running with no identity.
  if (!caller) throw new Error("No authenticated caller on this request.");
  return caller;
}
