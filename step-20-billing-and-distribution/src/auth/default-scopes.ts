// Step 16, after the live test in ChatGPT: a client that asks for none of
// Stockroom's scopes gets them proposed on OUR consent page.
//
// What we saw: Claude reads `scopes_supported` (the protected resource
// metadata) and asks for stockroom:read, write and admin. ChatGPT ignores it
// and always asks for openid, email, profile and offline_access only; when a
// tool then answers 403 insufficient_scope, it offers a reconnect that asks
// for the same four again. So ChatGPT could never call a tool.
//
// The fix: when an authorization request names no stockroom:* scope at all,
// add the three before Better Auth sees it. The person still decides: our
// consent page lists each one in plain words, and Cancel grants nothing.
// The role check on every call still applies (a member holding
// stockroom:admin is refused admin tools). This is NOT "no scope means every
// power": a token is only ever as strong as what the person approved.
// A client that asks for some stockroom scopes gets exactly what it asked.
import { SCOPES } from "../scopes";

export const AUTHORIZE_PATH = "/api/auth/oauth2/authorize";

export function withDefaultScopes(request: Request): Request {
  const url = new URL(request.url);
  if (request.method !== "GET" || url.pathname !== AUTHORIZE_PATH) return request;
  const asked = (url.searchParams.get("scope") ?? "").split(" ").filter(Boolean);
  if (asked.some((scope) => scope.startsWith("stockroom:"))) return request;
  url.searchParams.set("scope", [...asked, ...Object.values(SCOPES)].join(" "));
  return new Request(url, request);
}
