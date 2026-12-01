// Step 18: sign the eval in to a LOCAL server without a browser, for CI.
//
//   node evals/ci-signin.ts [--server http://localhost:8787]
//
// On the laptop, `claude mcp login` opens a browser once. CI has no browser,
// so this script walks the same OAuth flow Claude Code does, over plain HTTP:
// sign in (or sign up) as the eval account, ask /oauth2/authorize for a code
// as Claude Code's own client (its metadata document is on our allowlist),
// accept the consent, and swap the code for an access token (PKCE).
// Nothing here is a back door: it is the real flow, so it also proves in CI
// that a client can connect (the sign-in pages' API had no test before).
//
// It writes an MCP config with that token to a temporary file (outside the
// repo, readable only by this user) and prints its path and the company id.
// It refuses any server that is not on this computer: the eval account and
// its test password exist only locally.
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const i = argv.indexOf("--server");
const SERVER = new URL(i >= 0 && argv[i + 1] ? argv[i + 1]! : "http://localhost:8787");
if (!["localhost", "127.0.0.1"].includes(SERVER.hostname)) throw new Error("ci-signin only signs in to a local server.");
const BASE = SERVER.origin;

// The same account and test password as evals/README.md and test/users.ts.
export const EVAL_EMAIL = "eval@stockroom.test";
const PASSWORD = "correct-horse-battery";
// Claude Code's client: the same client_id and redirect it uses on the laptop.
const CLIENT_ID = "https://claude.ai/oauth/claude-code-client-metadata";
const REDIRECT = "http://localhost/callback";
const SCOPE = "openid offline_access stockroom:read stockroom:write stockroom:admin";

let cookie = "";
async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  // Better Auth refuses state-changing calls without a trusted Origin.
  headers.set("origin", BASE);
  if (cookie) headers.set("cookie", cookie);
  const res = await fetch(new URL(path, BASE), { ...init, headers, redirect: "manual" });
  const set = res.headers.getSetCookie().map((c) => c.split(";")[0]!);
  if (set.length) {
    const jar = new Map(cookie.split("; ").filter(Boolean).map((c) => [c.split("=")[0]!, c] as const));
    for (const c of set) jar.set(c.split("=")[0]!, c);
    cookie = [...jar.values()].join("; ");
  }
  return res;
}
const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

// 1. A browser session for the eval account (sign up the first time).
let res = await call("/api/auth/sign-in/email", json({ email: EVAL_EMAIL, password: PASSWORD }));
if (!res.ok) res = await call("/api/auth/sign-up/email", json({ email: EVAL_EMAIL, password: PASSWORD, name: "Eval" }));
if (!res.ok) throw new Error(`sign-in failed: ${res.status} ${await res.text()}`);

// 1b. The eval's fixture: Sana is a member of the eval company (cases
// 17-invite and the remove-member conversation name her). Added through the
// real invitation flow; skipped when she is already in.
// Step 20 (found when the eval's case 29 failed 0/3: Sana was never a
// member): a FIRST sign-up has no active company in its browser session, so
// the invitation was refused and the old `if (invite.ok)` skipped it
// silently. Choose the eval company first, and fail loudly on anything but
// "already a member".
const companies = (await (await call("/api/auth/organization/list")).json()) as { id: string }[];
if (!companies[0]) throw new Error("the eval account has no company");
res = await call("/api/auth/organization/set-active", json({ organizationId: companies[0].id }));
if (!res.ok) throw new Error(`could not choose the eval company: ${res.status} ${await res.text()}`);
// resend: an invitation the eval itself left pending (case 17 invites Sana)
// is reused instead of refused.
const invite = await call("/api/auth/organization/invite-member", json({ email: "sana@example.com", role: "member", resend: true }));
if (!invite.ok) {
  const text = await invite.text();
  if (!/already (a )?member/i.test(text)) throw new Error(`could not invite Sana: ${invite.status} ${text}`);
}
if (invite.ok) {
  const { id } = (await invite.json()) as { id: string };
  const evalCookie = cookie;
  cookie = "";
  res = await call("/api/auth/sign-in/email", json({ email: "sana@example.com", password: PASSWORD }));
  if (!res.ok) res = await call("/api/auth/sign-up/email", json({ email: "sana@example.com", password: PASSWORD, name: "Sana" }));
  res = await call("/api/auth/organization/accept-invitation", json({ invitationId: id }));
  if (!res.ok) throw new Error(`Sana could not accept the invitation: ${res.status} ${await res.text()}`);
  cookie = evalCookie;
}

// 2. Ask for a code as Claude Code would (PKCE, for our /mcp only).
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const authorize = new URL("/api/auth/oauth2/authorize", BASE);
for (const [k, v] of Object.entries({
  response_type: "code",
  client_id: CLIENT_ID,
  redirect_uri: REDIRECT,
  scope: SCOPE,
  state: randomBytes(8).toString("hex"),
  code_challenge: challenge,
  code_challenge_method: "S256",
  resource: `${BASE}/mcp`,
})) authorize.searchParams.set(k, v);

// The server answers with where a browser would go next: the consent page
// (first time), or straight back to the client with a code.
// (A browser gets a 302; a fetch like this one gets { redirect, url }.)
res = await call(authorize.pathname + authorize.search);
const next = res.headers.get("location") ?? ((await res.json().catch(() => ({}))) as { url?: string }).url;
if (!next) throw new Error(`authorize did not say where to go: ${res.status}`);
let target = new URL(next, BASE);

if (target.pathname === "/consent") {
  // 3. Accept, sending the signed copy of the request as the page would.
  res = await call("/api/auth/oauth2/consent", json({ accept: true, oauth_query: target.search.slice(1) }));
  const body = (await res.json()) as { url?: string };
  if (!body.url) throw new Error(`consent failed: ${res.status} ${JSON.stringify(body)}`);
  target = new URL(body.url, BASE);
}
const code = target.searchParams.get("code");
if (!code) throw new Error(`no code; the flow stopped at ${target.pathname}`);

// 4. Swap the code for an access token.
res = await call("/api/auth/oauth2/token", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: REDIRECT,
    client_id: CLIENT_ID,
    code_verifier: verifier,
    resource: `${BASE}/mcp`,
  }),
});
const token = (await res.json()) as { access_token?: string };
if (!token.access_token) throw new Error(`token exchange failed: ${res.status}`);

// The company the token is for (the eval account has exactly one).
const claims = JSON.parse(Buffer.from(token.access_token.split(".")[1]!, "base64url").toString()) as Record<string, unknown>;
const orgId = String(claims.org_id ?? ""); // ORG_CLAIM in src/auth/options.ts

const dir = mkdtempSync(join(tmpdir(), "stockroom-eval-auth-"));
const config = join(dir, "mcp.json");
writeFileSync(
  config,
  JSON.stringify({ mcpServers: { stockroom: { type: "http", url: `${BASE}/mcp`, headers: { Authorization: `Bearer ${token.access_token}` } } } }),
  { mode: 0o600 },
);
console.log(JSON.stringify({ config, orgId }));
