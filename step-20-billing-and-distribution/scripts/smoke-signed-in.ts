// Review fix (step 20, a gap since step 18): the live check after a deploy
// used to prove only that the server is up and refuses what it must. This
// one signs in as a dedicated smoke account, through the real OAuth flow as
// Claude Code's client (sign in, consent, code, token), and calls ONE tool:
// get_my_plan. It reads (from D1, the meter and Neon's billing table), costs
// no units and changes nothing, so a release that can't reach its databases,
// or that shipped code needing a missing column, fails here instead of in a
// customer's chat.
//
//   SMOKE_EMAIL=... SMOKE_PASSWORD=... node scripts/smoke-signed-in.ts https://stockroom-mcp-staging.mjunaidca.workers.dev
//
// The account must already exist on that server (create it once on the
// sign-in page; never sign up from CI). Its credentials live only in the
// GitHub environment's secrets. Nothing is printed but pass or fail.
import { createHash, randomBytes } from "node:crypto";

const base = process.argv[2]?.replace(/\/$/, "");
const email = process.env.SMOKE_EMAIL;
const password = process.env.SMOKE_PASSWORD;
if (!base || !email || !password) throw new Error("usage: SMOKE_EMAIL=... SMOKE_PASSWORD=... node scripts/smoke-signed-in.ts <https://server>");

const CLIENT_ID = "https://claude.ai/oauth/claude-code-client-metadata";
const REDIRECT = "http://localhost/callback";
const SCOPE = "openid offline_access stockroom:read";

let cookie = "";
async function call(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("origin", base!);
  if (cookie) headers.set("cookie", cookie);
  const res = await fetch(new URL(path, base), { ...init, headers, redirect: "manual" });
  const set = res.headers.getSetCookie().map((c) => c.split(";")[0]!);
  if (set.length) {
    const jar = new Map(cookie.split("; ").filter(Boolean).map((c) => [c.split("=")[0]!, c] as const));
    for (const c of set) jar.set(c.split("=")[0]!, c);
    cookie = [...jar.values()].join("; ");
  }
  return res;
}
const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const fail = (why: string): never => {
  console.error(`FAIL signed-in check: ${why}`);
  process.exit(1);
};

let res = await call("/api/auth/sign-in/email", json({ email, password }));
if (!res.ok) fail(`sign-in refused (${res.status})`);

const verifier = randomBytes(32).toString("base64url");
const authorize = new URL("/api/auth/oauth2/authorize", base);
for (const [k, v] of Object.entries({
  response_type: "code",
  client_id: CLIENT_ID,
  redirect_uri: REDIRECT,
  scope: SCOPE,
  state: randomBytes(8).toString("hex"),
  code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  code_challenge_method: "S256",
  resource: `${base}/mcp`,
})) authorize.searchParams.set(k, v);
res = await call(authorize.pathname + authorize.search);
const next = res.headers.get("location") ?? ((await res.json().catch(() => ({}))) as { url?: string }).url;
if (!next) fail(`authorize gave no next step (${res.status})`);
let target = new URL(next!, base);
if (target.pathname === "/consent") {
  res = await call("/api/auth/oauth2/consent", json({ accept: true, oauth_query: target.search.slice(1) }));
  const body = (await res.json()) as { url?: string };
  if (!body.url) fail(`consent failed (${res.status})`);
  target = new URL(body.url!, base);
}
const code = target.searchParams.get("code") ?? fail(`no code; stopped at ${target.pathname}`);
res = await call("/api/auth/oauth2/token", {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "authorization_code", code: code!, redirect_uri: REDIRECT, client_id: CLIENT_ID, code_verifier: verifier, resource: `${base}/mcp` }),
});
const token = ((await res.json()) as { access_token?: string }).access_token ?? fail(`token exchange failed (${res.status})`);

res = await fetch(`${base}/mcp`, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_my_plan", arguments: {} } }),
});
const text = await res.text();
const body = text.includes("data: ") ? text.split("\n").find((l) => l.startsWith("data: "))!.slice(6) : text;
const reply = JSON.parse(body) as { result?: { isError?: boolean; structuredContent?: { plan?: string } } };
if (res.status !== 200 || reply.result?.isError || !reply.result?.structuredContent?.plan) fail(`get_my_plan did not answer (${res.status})`);
console.log(`ok   signed in and get_my_plan answered (plan ${reply.result!.structuredContent!.plan})`);
