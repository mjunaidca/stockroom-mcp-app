// Step 20: the small JSON API behind our /billing page (web/pages/Billing.tsx),
// and the Stripe webhook route. None of this is reachable through /mcp.
//
//   GET  /api/billing/account   who you are, and each company you belong to:
//                               your role, its plan, its usage this month
//   POST /api/billing/checkout  { company, plan }  -> { url } on Stripe
//   POST /api/billing/portal    { company }        -> { url } on Stripe
//   POST /api/stripe/webhook    Stripe's signed events (src/platform/billing/billing.ts)
//
// Who you are comes from the Better Auth session cookie (the same sign-in
// you used to connect Claude or ChatGPT), never from the request body. The
// company in the body is only a choice among YOUR companies, checked against
// D1 on every call, and changing a plan needs the admin role.
//
// Cross-site requests: a page on another site could make your browser POST
// here with your cookie. So the two POSTs only accept JSON from our own
// origin (the Origin header browsers always send on a POST).
import { z } from "zod";
import { env } from "cloudflare:workers";
import { auth, membershipsOf } from "../auth/auth";
import { BillingError, FREE_ACCOUNT, handleStripeWebhook, openPortal, readAccount, startCheckout, type BillingAccount } from "./billing";
import { PAID_PLANS, PLANS } from "../plans";
import { requestIdFor } from "../tenant";
import { usageOf, type Usage } from "./usage";

const CheckoutBody = z.object({ company: z.string().min(1).max(100), plan: z.enum(PAID_PLANS) });
const PortalBody = z.object({ company: z.string().min(1).max(100) });

export async function billingRoutes(request: Request): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (pathname === "/api/stripe/webhook" && request.method === "POST") return handleStripeWebhook(request);
  if (!pathname.startsWith("/api/billing/")) return null;

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) return Response.json({ error: "Sign in first." }, { status: 401 });
  const userId = session.user.id;
  const requestId = requestIdFor(request);

  if (pathname === "/api/billing/account" && request.method === "GET") {
    return Response.json(await accountView(userId, session.user.email, session.user.name));
  }

  if (request.method !== "POST") return Response.json({ error: "Not found." }, { status: 404 });
  if (!sameOrigin(request)) return Response.json({ error: "Requests must come from this site." }, { status: 403 });
  const json = await request.json().catch(() => null);
  try {
    if (pathname === "/api/billing/checkout") {
      const body = CheckoutBody.safeParse(json);
      if (!body.success) return Response.json({ error: "Choose a company and the Pro or Team plan." }, { status: 400 });
      return Response.json(await startCheckout({ orgId: body.data.company, userId, plan: body.data.plan, requestId }));
    }
    if (pathname === "/api/billing/portal") {
      const body = PortalBody.safeParse(json);
      if (!body.success) return Response.json({ error: "Choose a company." }, { status: 400 });
      return Response.json(await openPortal({ orgId: body.data.company, userId, requestId }));
    }
  } catch (error) {
    if (error instanceof BillingError) {
      const status = error.code === "not_admin" || error.code === "not_a_member" ? 403 : error.code === "not_configured" ? 503 : 409;
      console.error(JSON.stringify({ event: "billing_refused", reason: error.code, userId, requestId }));
      return Response.json({ error: error.message, code: error.code }, { status });
    }
    throw error;
  }
  return Response.json({ error: "Not found." }, { status: 404 });
}

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("Origin");
  return origin !== null && origin === new URL(env.BETTER_AUTH_URL).origin && (request.headers.get("Content-Type") ?? "").startsWith("application/json");
}

export interface CompanyView {
  id: string;
  name: string;
  role: "admin" | "member";
  account: BillingAccount;
  limits: (typeof PLANS)[keyof typeof PLANS];
  usage: Usage | null;
}

// Everything the page shows, for this person only.
async function accountView(userId: string, email: string, name: string) {
  const memberships = await membershipsOf(userId);
  const ids = memberships.map((m) => m.organizationId);
  const names = new Map<string, string>();
  if (ids.length > 0) {
    const { results } = await env.DB.prepare(`SELECT "id", "name" FROM "organization" WHERE "id" IN (${ids.map(() => "?").join(",")})`)
      .bind(...ids)
      .all<{ id: string; name: string }>();
    for (const r of results) names.set(r.id, r.name);
  }
  const companies: CompanyView[] = await Promise.all(
    memberships.map(async (m) => {
      const account = await readAccount(m.organizationId).catch(() => FREE_ACCOUNT);
      const role: "admin" | "member" = m.role.split(",").includes("admin") ? "admin" : "member";
      return {
        id: m.organizationId,
        name: names.get(m.organizationId) ?? "Company",
        role,
        account,
        limits: PLANS[account.plan],
        usage: await usageOf(m.organizationId).catch(() => null),
      };
    }),
  );
  return {
    user: { name, email },
    companies,
    plans: PAID_PLANS.map((p) => ({ id: p, ...PLANS[p] })),
    free: PLANS.free,
    // The listing profile (DISCUSSION.md): off on a deployment listed in a
    // directory that forbids upsells; the page still lets admins manage.
    upsell: String(env.BILLING_UPSELL) !== "off",
  };
}
