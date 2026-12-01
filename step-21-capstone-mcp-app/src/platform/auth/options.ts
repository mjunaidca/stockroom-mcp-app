// The Better Auth configuration WITHOUT a database, so two places share it:
// the Worker (src/platform/auth/auth.ts, with D1) and the schema generator
// (auth.cli.ts, run by the Better Auth CLI in Node). Both must see the same
// plugins, or the generated tables would not match what the Worker uses.
// Nothing here may import "cloudflare:workers": the CLI can't load it.
import type { BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { SCOPES } from "../scopes";
import { displayNameProblem } from "../untrusted";
import { allowedClientMetadataUrl, fetchAllowedClientMetadata } from "./client-allowlist";
import { companyForConsent, needsCompanyPicker } from "./company-choice";

// One membership row: the company and the user's role in it.
export interface Membership {
  organizationId: string;
  role: string;
}

export interface AuthSettings {
  // Where this Worker is reachable: http://localhost:8787 in dev, the
  // workers.dev URL in production. Issuer, links and token audience use it.
  baseURL: string;
  // Reads the member table. Passed in (not imported) so this file stays
  // free of Cloudflare-only imports.
  membershipsOf: (userId: string) => Promise<Membership[]>;
  // Adds a new company to the tenant registry (shared tier). Passed in for
  // the same reason as membershipsOf.
  registerTenant: (orgId: string) => Promise<void>;
}

// The claim in the access token that carries the company chosen at connect.
export const ORG_CLAIM = "org_id";

// Pages in the React app (web/). Better Auth redirects the browser to them.
export const PAGES = {
  signIn: "/sign-in",
  selectCompany: "/select-company",
  consent: "/consent",
} as const;

export function authOptions({ baseURL, membershipsOf, registerTenant }: AuthSettings) {
  return {
    baseURL,
    // Only our own pages may call the auth API from a browser.
    trustedOrigins: [baseURL],

    // The jwt plugin's /token route hands a session a JWT. MCP clients get
    // their tokens from /oauth2/token instead, so this door stays shut
    // (Better Auth's MCP docs say the same).
    //
    // Review fix (step 20, open since step 04): Better Auth's own
    // "invite a member" route is closed too. Invitations come only from our
    // invite_member tool (admin check in D1, audit log, 48-hour expiry, one
    // live link per person). Accepting stays open: our accept page uses it,
    // and Better Auth checks the signed-in email matches the invitation.
    // What this does NOT prove is that the person owns that email (no email
    // service, so no verification): see SECURITY.md, "Invitations without
    // email verification", an accepted risk.
    disabledPaths: ["/token", "/organization/invite-member"],

    // Slow down password guessing. Counts live in D1 (the rateLimit table),
    // so every copy of the Worker shares them and they survive restarts;
    // the default in-memory store would count per copy and forget.
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60, // seconds
      max: 100, // requests per window, per IP, per path
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 5 },
      },
    },
    advanced: {
      // Cloudflare puts the caller's real IP in cf-connecting-ip and sets it
      // itself (a client can't fake it). Better Auth's default,
      // x-forwarded-for, is not set by Cloudflare, so limits keyed on it
      // would never apply.
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
    },

    // Choice A: email and password, nothing external. Email verification is
    // off because we have no email service yet; turn it on before a client
    // goes live (book lesson 18.1: know who is calling).
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
    },

    databaseHooks: {
      user: {
        // Step 16: a display name is text anyone chooses that later reaches an
        // admin's model (list_company_members), so keep it a name: up to 60
        // letters, spaces and . ' - (src/platform/untrusted.ts). Checked on sign-up
        // and on every change. Returning false refuses the write.
        update: {
          before: async (user) => {
            if (typeof user.name === "string" && displayNameProblem(user.name)) return false;
            return { data: user };
          },
        },
        create: {
          before: async (user) => {
            if (displayNameProblem(user.name)) return false;
            return { data: { ...user, name: user.name.trim() } };
          },
          // Every user belongs to a company: a first sign-up creates a
          // personal one and makes the user its owner.
          after: async (user, ctx) => {
            if (!ctx) return;
            const now = new Date();
            const org = await ctx.context.adapter.create<{ id: string }>({
              model: "organization",
              data: {
                name: `${user.name || user.email}'s company`,
                slug: `personal-${user.id.toLowerCase()}`,
                createdAt: now,
              },
            });
            await ctx.context.adapter.create({
              model: "member",
              data: { organizationId: org.id, userId: user.id, role: "owner", createdAt: now },
            });
            // Written straight through the adapter, so the organization
            // plugin's hooks don't run: register the company here too.
            await registerTenant(org.id);
          },
        },
      },
      session: {
        create: {
          // Start every sign-in with a company selected, so a user with one
          // company never sees the picker.
          before: async (session) => {
            const [first] = await membershipsOf(session.userId);
            return { data: { ...session, activeOrganizationId: first?.organizationId ?? null } };
          },
        },
      },
    },

    plugins: [
      // Signs access tokens (JWTs) and publishes the public keys at /jwks.
      // Our tokens come from the OAuth flow, so the plugin's own /token
      // route and its session-JWT header are switched off.
      jwt({ disableSettingJwtHeader: true }),

      // Companies (tenants), members and roles. Step 21: Better Auth's three
      // default roles, "owner", "admin" and "member" (SPEC.md 2). The
      // creator of a company is its owner.
      organization({
        creatorRole: "owner",
        allowUserToCreateOrganization: true,
        // Every company joins the tenant registry on the shared tier the
        // moment it exists. Without a row, /mcp refuses the company.
        organizationHooks: {
          afterCreateOrganization: async ({ organization }) => {
            await registerTenant(organization.id);
          },
        },
      }),

      // The OAuth 2.1 authorization server for MCP. It replaces the plain
      // oauthProvider() plugin (never use both).
      mcp({
        // The protected resource: tokens are minted for this URL only
        // (the token's audience), so a token for another server never works here.
        resource: `${baseURL}/mcp`,
        loginPage: PAGES.signIn,
        consentPage: PAGES.consent,
        // Choice C: after sign-in, ask which company to connect, but only
        // when the user has more than one.
        postLogin: {
          page: PAGES.selectCompany,
          shouldRedirect: async ({ user, session, isContinuation }) =>
            needsCompanyPicker(await membershipsOf(user.id), session.activeOrganizationId as string | null | undefined, isContinuation),
          // The consent (and every token from it) is tied to this company.
          consentReferenceId: async ({ user, session }) =>
            companyForConsent(await membershipsOf(user.id), session.activeOrganizationId as string | null | undefined),
        },
        // Put the company into the access token. The role is NOT put here:
        // /mcp looks it up on every request, so a demotion bites at once.
        customAccessTokenClaims: ({ referenceId }) => ({ [ORG_CLAIM]: referenceId }),
        // offline_access lets Claude and ChatGPT get refresh tokens.
        // Step 16: the three stockroom:* scopes say what the CLIENT may do
        // (src/platform/scopes.ts enforces them on /mcp). They are published in the
        // protected resource metadata (scopes_supported), so Claude and
        // ChatGPT ask for them when they connect.
        scopes: ["openid", "profile", "email", "offline_access", ...Object.values(SCOPES)],
        // Only people sign in here. No client_credentials (machine-only)
        // tokens: neither Claude nor ChatGPT uses them, and every token must
        // belong to a user in a company.
        grantTypes: ["authorization_code", "refresh_token"],
        accessTokenExpiresIn: 60 * 60, // 1 hour
      }),

      // Choice B: clients identify themselves with a Client ID Metadata
      // Document (their client_id is an https URL describing them). Only
      // Claude's and ChatGPT's documents are accepted. DCR stays off.
      cimd({
        metadataProfile: "mcp-2026-07-28",
        isMetadataDocumentUrlAllowed: (url) => allowedClientMetadataUrl(url),
        fetchClientMetadataResource: fetchAllowedClientMetadata,
      }),
    ],
  } satisfies BetterAuthOptions;
}
