// A company's people: who is in it, which companies a person is in, and a
// company's life (invite, remove). All in D1, the auth database. Every query
// takes the company from the verified tenant context, never from tool input.
import { env } from "cloudflare:workers";
import { auth } from "./auth/auth";
import { roleFrom, type Role, type TenantContext } from "./tenant";

export interface CompanyMember {
  name: string;
  email: string;
  role: string;
  joinedAt: string;
}

// At most this many members in one answer, so a big company can't flood the
// model's context.
export const MEMBER_LIST_LIMIT = 100;

export async function listCompanyMembers(orgId: string): Promise<CompanyMember[]> {
  const { results } = await env.DB.prepare(
    `SELECT u."name" AS name, u."email" AS email, m."role" AS role, m."createdAt" AS joinedAt
       FROM "member" m JOIN "user" u ON u."id" = m."userId"
      WHERE m."organizationId" = ?
      ORDER BY m."createdAt"
      LIMIT ?`,
  )
    .bind(orgId, MEMBER_LIST_LIMIT)
    .all<CompanyMember>();
  return results;
}

export interface MyCompany {
  name: string;
  role: Role;
  // The company this connection speaks for.
  current: boolean;
}

// The companies the CALLER belongs to. No company IDs in the answer: the
// model never needs one (no tool takes one), so it never gets to hold one.
export async function listMyCompanies(ctx: TenantContext): Promise<MyCompany[]> {
  const { results } = await env.DB.prepare(
    `SELECT o."id" AS id, o."name" AS name, m."role" AS role
       FROM "member" m JOIN "organization" o ON o."id" = m."organizationId"
      WHERE m."userId" = ?
      ORDER BY m."createdAt"
      LIMIT 50`,
  )
    .bind(ctx.userId)
    .all<{ id: string; name: string; role: string }>();
  return results.map((r) => ({
    name: r.name,
    role: roleFrom(r.role),
    current: r.id === ctx.orgId,
  }));
}

// How long an invitation link works: Better Auth's default, 48 hours.
export const INVITATION_TTL_MS = 48 * 60 * 60 * 1000;

// Owners aren't invited: a company's owner is the person who created it.
export type InvitableRole = Exclude<Role, "owner">;

export type InviteResult =
  | { ok: true; email: string; role: InvitableRole; acceptUrl: string; expiresAt: string; replacedPending: boolean }
  | { ok: false; message: string };

// Creates a Better Auth invitation for ctx's company and returns the link the
// admin sends to the person. There is no email service yet (deferred), so the
// admin shares the link themselves. The person signs in (or signs up) with
// THAT email on the accept page, and Better Auth adds them as a member.
//
// Written through Better Auth's own adapter (auth.$context), not raw SQL, so
// the row has exactly the shape (dates included) its accept endpoint expects.
// Its createInvitation API needs a browser session, which an MCP call has not.
export async function inviteMember(ctx: TenantContext, email: string, role: InvitableRole): Promise<InviteResult> {
  const normalized = email.trim().toLowerCase();
  const already = await env.DB.prepare(
    `SELECT 1 FROM "member" m JOIN "user" u ON u."id" = m."userId" WHERE m."organizationId" = ? AND lower(u."email") = ?`,
  )
    .bind(ctx.orgId, normalized)
    .first();
  if (already) return { ok: false, message: `${normalized} is already a member of this company. Nothing was sent.` };

  const { adapter } = await auth.$context;
  // One live invitation per person per company: a new invite replaces the
  // old one, so an old link someone forwarded stops working.
  const pending = await env.DB.prepare(
    `UPDATE "invitation" SET "status" = 'canceled' WHERE "organizationId" = ? AND lower("email") = ? AND "status" = 'pending'`,
  )
    .bind(ctx.orgId, normalized)
    .run();
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
  const invitation = await adapter.create<{ id: string }>({
    model: "invitation",
    data: { organizationId: ctx.orgId, email: normalized, role, status: "pending", expiresAt, createdAt: new Date(), inviterId: ctx.userId },
  });
  return {
    ok: true,
    email: normalized,
    role,
    acceptUrl: `${env.BETTER_AUTH_URL}/accept-invitation?id=${encodeURIComponent(invitation.id)}`,
    expiresAt: expiresAt.toISOString(),
    replacedPending: (pending.meta.changes ?? 0) > 0,
  };
}

export type RemoveResult = { ok: true; email: string; name: string } | { ok: false; message: string };

// Removes a person from ctx's company. Their token keeps its signature until
// it expires, but /mcp re-checks membership on every request
// (resolveTenant), so their very next call is refused.
export async function removeMember(ctx: TenantContext, email: string): Promise<RemoveResult> {
  const normalized = email.trim().toLowerCase();
  const target = await env.DB.prepare(
    `SELECT m."id" AS memberId, m."role" AS role, u."id" AS userId, u."name" AS name
       FROM "member" m JOIN "user" u ON u."id" = m."userId"
      WHERE m."organizationId" = ? AND lower(u."email") = ?`,
  )
    .bind(ctx.orgId, normalized)
    .first<{ memberId: string; role: string; userId: string; name: string }>();
  if (!target) return { ok: false, message: `${normalized} is not a member of this company. Nothing was changed.` };
  // Step 21 (SPEC.md 2): admins remove members and admins, never an owner.
  if (roleFrom(target.role) === "owner") {
    return { ok: false, message: `${normalized} is an owner of this company, and owners can't be removed with this tool. Nothing was changed.` };
  }

  // Review fix (step 20, a race since step 07): the "is this the last
  // admin?" count and the delete used to be two statements, so two admins
  // removing each other at the same moment could both see "2 admins" and
  // leave the company with none. Now it is ONE statement: delete this
  // member only if they are not an admin, or another admin remains. D1 runs
  // one statement at a time, so the second removal sees the first one's
  // result and deletes nothing.
  const removed = await env.DB.prepare(
    `DELETE FROM "member"
      WHERE "id" = ? AND "organizationId" = ?
        AND (',' || "role" || ',' NOT LIKE '%,admin,%'
             OR (SELECT count(*) FROM "member" o
                  WHERE o."organizationId" = ? AND o."id" <> ?
                    AND (',' || o."role" || ',' LIKE '%,admin,%' OR ',' || o."role" || ',' LIKE '%,owner,%')) >= 1)`,
  )
    .bind(target.memberId, ctx.orgId, ctx.orgId, target.memberId)
    .run();
  if ((removed.meta.changes ?? 0) === 0) {
    return { ok: false, message: `${normalized} is this company's only admin. Make someone else an admin first. Nothing was changed.` };
  }
  return { ok: true, email: normalized, name: target.name };
}

// Step 21: how many OTHER people in the company are admins or owners (the
// "approve your own PO" exception, SPEC.md 2, needs to know if anyone else
// could approve). Read fresh from D1, like every role.
export async function countOtherAdmins(orgId: string, userId: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT count(*) AS n FROM "member"
      WHERE "organizationId" = ? AND "userId" <> ?
        AND (',' || "role" || ',' LIKE '%,admin,%' OR ',' || "role" || ',' LIKE '%,owner,%')`,
  )
    .bind(orgId, userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// Step 21: the people a plan counts: members plus pending invitations, so
// the limit can't be passed by inviting first and accepting later. (An
// expired invitation still counts until it is replaced or the person is
// invited again: a known v1 limit; Better Auth keeps the row "pending".)
export async function countPeople(orgId: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT (SELECT count(*) FROM "member" WHERE "organizationId" = ?1)
          + (SELECT count(*) FROM "invitation" WHERE "organizationId" = ?1 AND "status" = 'pending' AND "expiresAt" > ?2) AS n`,
  )
    // An expired invitation no longer holds a seat (it was a known limit):
    // expiresAt is ISO 8601 text, so it compares correctly as a string.
    .bind(orgId, new Date().toISOString())
    .first<{ n: number }>();
  return row?.n ?? 0;
}
