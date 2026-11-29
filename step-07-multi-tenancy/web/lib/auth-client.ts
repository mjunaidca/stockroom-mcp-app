// Better Auth's browser client. It talks to /api/auth on this same Worker.
// oauthProviderClient() is what ties these pages to the OAuth flow: when a
// page was opened by /oauth2/authorize, the URL carries a signed copy of the
// authorization request, and the plugin sends it along with every POST
// (sign-in, company choice, consent), so the server knows which flow to resume.
import { createAuthClient } from "better-auth/react";
import { organizationClient } from "better-auth/client/plugins";
import { oauthProviderClient } from "@better-auth/oauth-provider/client";

export const authClient = createAuthClient({
  plugins: [organizationClient(), oauthProviderClient()],
});

// True when this page is part of a connect flow from Claude or ChatGPT
// (Better Auth signs the request parameters and adds `sig`).
export function inOAuthFlow(): boolean {
  return new URLSearchParams(window.location.search).has("sig");
}

// The server answers flow steps with { redirect: true, url }. Follow it.
export function follow(result: { data?: unknown } | null | undefined): boolean {
  const data = result?.data as { redirect?: boolean; url?: string } | undefined;
  if (data?.redirect && data.url) {
    window.location.assign(data.url);
    return true;
  }
  return false;
}
