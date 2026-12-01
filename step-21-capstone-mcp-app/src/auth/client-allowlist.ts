// Which MCP clients may connect, and how we fetch their metadata documents.
//
// With CIMD, a client's client_id is an https URL, and our auth server
// fetches it. Fetching a URL a stranger hands us is a server-side request
// forgery risk, so Better Auth asks the app to supply a strict fetcher.
// Its ready-made one needs Node's DNS and sockets, which Workers lack, so we
// do the simpler safe thing: only fetch from hosts we know (Choice B).

// Claude (claude.ai web, Desktop, mobile, Claude Code) and ChatGPT publish
// their documents (and ChatGPT its signing keys) under /oauth/ on these
// hosts, e.g. https://chatgpt.com/oauth/client.json. Only that path counts,
// so nothing else served by those sites can pose as a client on our consent
// page. Add an entry here to let another client in.
const ALLOWED_HOSTS = new Set(["claude.ai", "chatgpt.com"]);
const ALLOWED_PATH_PREFIX = "/oauth/";

export function allowedClientMetadataUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    !url.username &&
    !url.password &&
    ALLOWED_HOSTS.has(url.hostname) &&
    url.pathname.startsWith(ALLOWED_PATH_PREFIX) &&
    !url.pathname.includes("..")
  );
}

// Used for the metadata document and for anything it points to (a jwks_uri),
// so it re-checks the host itself instead of trusting the caller.
export async function fetchAllowedClientMetadata(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = input instanceof Request ? input.url : String(input);
  if (!allowedClientMetadataUrl(url)) {
    throw new TypeError(`client metadata host not allowed: ${new URL(url).hostname}`);
  }
  // A redirect could send us to a host we never approved, so refuse them.
  const headers = new Headers(init?.headers);
  // Some hosts refuse requests that don't say who is asking.
  if (!headers.has("User-Agent")) headers.set("User-Agent", "stockroom-inventory (MCP client metadata fetch)");
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers,
      redirect: "manual",
      signal: init?.signal ?? AbortSignal.timeout(5000),
    });
  } catch (error) {
    console.error(JSON.stringify({ event: "client_metadata_fetch_threw", path: new URL(url).pathname, error: String(error) }));
    throw error;
  }
  // 304 Not Modified is NOT a redirect: Better Auth's CIMD plugin re-checks a
  // cached document with If-None-Match once its max-age runs out (chatgpt.com
  // sends max-age=300 and an ETag), and 304 means "still the same". Treating
  // it as a redirect broke ChatGPT sign-in five minutes after the first one.
  if ([301, 302, 303, 307, 308].includes(response.status)) {
    console.error(JSON.stringify({ event: "client_metadata_redirect_refused", path: new URL(url).pathname, status: response.status, location: response.headers.get("location") }));
    throw new TypeError("client metadata redirects are not followed");
  }
  // A refused fetch (a bot challenge, an outage) otherwise reaches the user
  // only as Better Auth's vague "network error", so log what happened.
  // (304 is fine too: it means "your cached copy is still good".)
  if (!response.ok && response.status !== 304) {
    console.error(JSON.stringify({ event: "client_metadata_fetch_failed", host: new URL(url).hostname, path: new URL(url).pathname, status: response.status, server: response.headers.get("server"), cfMitigated: response.headers.get("cf-mitigated") }));
  }
  return response;
}
