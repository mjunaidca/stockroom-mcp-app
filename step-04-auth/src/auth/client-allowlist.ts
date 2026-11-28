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
  if (!headers.has("User-Agent")) headers.set("User-Agent", "learn-mcp-step-04 (MCP client metadata fetch)");
  const response = await fetch(url, {
    ...init,
    headers,
    redirect: "manual",
    signal: init?.signal ?? AbortSignal.timeout(5000),
  });
  if (response.status >= 300 && response.status < 400) {
    throw new TypeError("client metadata redirects are not followed");
  }
  return response;
}
