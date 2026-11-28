// Reads about the caller's company. Every query takes the company ID from
// the verified caller, never from tool input.
import { env } from "cloudflare:workers";

export interface CompanyMember {
  name: string;
  email: string;
  role: string;
  joinedAt: string;
}

// At most this many members in one answer, so a big company can't flood the
// model's context. Paging can come when a company is that big (step 07).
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
