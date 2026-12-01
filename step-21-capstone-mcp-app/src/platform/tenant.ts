// The tenant module: who this request is for, resolved ONCE per request,
// and the helpers every later step uses to name things per company.
//
// The company comes only from the verified access token (chosen when the
// user connected; a token speaks for one company for its whole life). The
// membership, the role and the tier come from D1 on EVERY request, so a
// removed member or a demoted admin loses access on their next call, not
// when their token expires (book lesson 18.14).
import type { AuthInfo } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { ORG_CLAIM } from "./auth/options";

// Step 21: three roles (SPEC.md 2). owner: everything, plus the approval
// limit, the plan and billing; admin: approvals, settings, suppliers,
// imports, people; member: day-to-day stock and purchase orders.
export type Role = "owner" | "admin" | "member";
const RANK: Record<Role, number> = { member: 1, admin: 2, owner: 3 };

// Is this role at least that one? (An owner is also an admin.)
export const atLeast = (role: Role, needed: Role): boolean => RANK[role] >= RANK[needed];

// Better Auth stores roles as text (a member can hold several,
// comma-separated). The highest one counts; anything unknown is a member.
export function roleFrom(raw: string): Role {
  const roles = raw.split(",").map((r) => r.trim());
  return roles.includes("owner") ? "owner" : roles.includes("admin") ? "admin" : "member";
}
export type Tier = "shared" | "dedicated";

export interface TenantContext {
  orgId: string;
  userId: string;
  // What the user may do in this company (membership decides WHICH
  // company's data; the role decides WHAT they may do there).
  role: Role;
  // Which database the company lives in. Stockroom Inventory v1 offers only
  // the shared tier (SPEC.md section 10); the router refuses anything else.
  tier: Tier;
  // One id per /mcp request, carried into logs and background work, so one
  // call can be traced across everything it touches.
  requestId: string;
}

// The verified JWT payload, as far as we use it.
export interface AccessTokenClaims {
  sub?: string;
  azp?: string;
  scope?: string;
  exp?: number;
  [ORG_CLAIM]?: unknown;
}

// Why a valid token was still refused. Both answers are 403: signing in
// again would not help, only reconnecting to another company (or an
// operator fixing the registry) would.
export type TenantRefusal = "not_a_member" | "no_tenant_record";

export type TenantResolution = { ok: true; ctx: TenantContext } | { ok: false; reason: TenantRefusal };

// One D1 round trip: the membership (with its current role) and the
// company's tier. LEFT JOIN so we can tell "not a member" from "a company
// the registry doesn't know", which is an operator problem, not the user's.
export async function resolveTenant(claims: AccessTokenClaims, requestId: string): Promise<TenantResolution> {
  const userId = claims.sub;
  const orgId = claims[ORG_CLAIM];
  if (!userId || typeof orgId !== "string" || !orgId) return { ok: false, reason: "not_a_member" };
  return currentTenant(orgId, userId, requestId);
}

// The same check for a company and person we already know, read fresh from
// D1. resolveTenant uses it for every /mcp request; step 12's queue consumer
// uses it before every envelope, because the person who started an import
// may have been removed or demoted since (AGENTS.md: authority at run time).
export async function currentTenant(orgId: string, userId: string, requestId: string): Promise<TenantResolution> {
  if (!orgId || !userId) return { ok: false, reason: "not_a_member" };
  const row = await env.DB.prepare(
    `SELECT m."role" AS role, t."tier" AS tier
       FROM "member" m LEFT JOIN "tenant" t ON t."org_id" = m."organizationId"
      WHERE m."userId" = ? AND m."organizationId" = ?`,
  )
    .bind(userId, orgId)
    .first<{ role: string; tier: Tier | null }>();
  if (!row) return { ok: false, reason: "not_a_member" };
  // Fail closed: a company missing from the registry is refused, never
  // treated as shared, or an enterprise company with a lost row would have
  // its queries sent to the shared database.
  if (!row.tier) return { ok: false, reason: "no_tenant_record" };
  const role = roleFrom(row.role);
  return { ok: true, ctx: { orgId, userId, role, tier: row.tier, requestId } };
}

// Where a company's data lives, from the registry alone (no person
// involved). Step 12's dead-letter consumer uses it to record that an
// envelope gave up, even if the person who started the import is gone.
export async function tenantRoute(orgId: string): Promise<Pick<TenantContext, "orgId" | "tier"> | null> {
  const row = await env.DB.prepare(`SELECT "tier" AS tier FROM "tenant" WHERE "org_id" = ?`)
    .bind(orgId)
    .first<{ tier: Tier }>();
  return row ? { orgId, tier: row.tier } : null;
}

// Adds a company to the registry on the shared tier. Called when a company
// is created; INSERT OR IGNORE so a retry can't fail or change a tier.
export async function registerTenant(orgId: string): Promise<void> {
  await env.DB.prepare(`INSERT OR IGNORE INTO "tenant" ("org_id", "tier") VALUES (?, 'shared')`).bind(orgId).run();
}

// Cloudflare puts a unique Ray ID on every request; use it so our logs line
// up with Cloudflare's. Tests and local runs have none, so fall back.
export function requestIdFor(request: Request): string {
  return request.headers.get("cf-ray") ?? crypto.randomUUID();
}

// The MCP SDK passes AuthInfo through to every handler (and to the server
// factory); the tenant context rides in its `extra` field.
export function toAuthInfo(token: string, claims: AccessTokenClaims, ctx: TenantContext): AuthInfo {
  return {
    token,
    clientId: claims.azp ?? "unknown",
    scopes: claims.scope?.split(" ") ?? [],
    expiresAt: claims.exp,
    extra: { tenant: ctx },
  };
}

export function tenantFrom(authInfo: AuthInfo | undefined): TenantContext {
  const ctx = authInfo?.extra?.tenant as TenantContext | undefined;
  // Unreachable through /mcp (the tenant is resolved first); a loud failure
  // is safer than a tool running with no company.
  if (!ctx) throw new Error("No tenant context on this request.");
  return ctx;
}

// ---- Names that carry the company ------------------------------------------
// Book lesson 18.12: rows are not the only thing that can leak. Every KV key,
// Durable Object name, cache entry and log line starts with the company, and
// is built ONLY by these helpers from the verified context, never from tool
// input. Each part is URI-encoded, so a part containing ":" can't fake a
// deeper key, and the company always comes first.
const part = (value: string) => {
  if (!value) throw new Error("A tenant-scoped name can't have an empty part.");
  return encodeURIComponent(value);
};

// A Workers KV key for this company: tenantKey(ctx, "settings") is
// "org:<orgId>:settings".
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part after the company.");
  return ["org", part(ctx.orgId), ...parts.map(part)].join(":");
}

// A Durable Object name (step 11). Per person by default,
// "org:<orgId>:user:<userId>"; "company" for company-wide state, "org:<orgId>".
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">, scope: "user" | "company" = "user"): string {
  return scope === "company" ? `org:${part(ctx.orgId)}` : `org:${part(ctx.orgId)}:user:${part(ctx.userId)}`;
}

// What every queue message, Workflow run, task and event carries (steps 12
// to 15). The handler that receives it must re-check the membership and role
// with resolveTenant-style lookups before acting, because the person may have
// been removed since the work was queued.
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

export function toEnvelope(ctx: TenantContext): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}

// One structured log line per event, always naming the company, the person
// and the request (lesson 18.12). Never put rows, SQL, parameters or tokens
// in `fields`.
export function logEvent(ctx: Pick<TenantContext, "orgId" | "userId" | "requestId">, event: string, fields: Record<string, unknown> = {}) {
  console.error(JSON.stringify({ event, orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId, ...fields }));
}
