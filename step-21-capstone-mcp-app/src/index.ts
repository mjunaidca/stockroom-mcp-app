import { localhostAllowedOrigins, McpServer, originValidationResponse, type McpRequestContext } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { requireMcpAuth } from "@better-auth/mcp";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { widgets } from "./widgets";
import { skillsExtension } from "./skills";
import { auth } from "./auth/auth";
import { limitWrites } from "./write-limit";
import { requireToolScopes } from "./scopes";
import { confirmationCodec, reportConfirmations } from "./confirm";
import { withDefaultScopes } from "./auth/default-scopes";
import { SCOPES } from "./scopes";
import { auditTools } from "./audit";
import { span, traceTools } from "./telemetry";
import { logEvent, requestIdFor, resolveTenant, tenantFrom, tenantKey, toAuthInfo, type AccessTokenClaims, type TenantContext } from "./tenant";
import { consumeImports } from "./import-consumer";
import { registerTasks } from "./tasks";
import { registerEvents } from "./event-methods";
import { consumeEvents, EVENTS_QUEUE, type EventMessage } from "./webhooks";
import type { ImportMessage } from "./imports";
import { registerSalesTools } from "./tools/sales";
import { registerOrderTools } from "./tools/orders";
import { registerEventTools } from "./tools/events";
import { registerImportTools } from "./tools/imports";
import { registerReportTools } from "./tools/reports";
import { registerDraftTools } from "./tools/draft";
import { registerCompanyTools } from "./tools/company";
import { registerKnowledgeTools } from "./tools/knowledge";
import { registerDashboardTools } from "./tools/dashboard";
import { billingRoutes } from "./billing-routes";
import { meterTools } from "./usage";
import { registerBillingTools } from "./tools/billing";

// Request scope: the handler calls this factory for EVERY request, so each
// request gets its own McpServer and nothing leaks from one caller to another.
//
// `tenant` is who this request is for (company, user, role, tier), resolved from
// the verified token before the server is built. Every tool below closes
// over it, so no tool ever takes a user or company ID as input.
function createServer({ authInfo }: McpRequestContext): McpServer {
  const tenant: TenantContext = tenantFrom(authInfo);
  // Step 16: confirmations for destructive tools (src/confirm.ts). The SDK
  // checks every echoed requestState with this codec BEFORE any tool runs:
  // a changed, expired or someone else's confirmation never reaches our code.
  const confirmations = confirmationCodec(tenant);
  const server = new McpServer({ name: "stockroom-inventory", version: "1.0.0" }, { requestState: { verify: confirmations.verify } });
  // Step 17: one log line and one span per tool call (src/telemetry.ts),
  // installed before everything else so it sees what the client saw.
  traceTools(server, tenant, authInfo?.clientId ?? "unknown");
  // Step 16: the audit log (src/audit.ts), installed FIRST so the write
  // limit and the scopes wrap it: a call they refuse is still recorded.
  auditTools(server, tenant, authInfo?.clientId ?? "unknown");
  // Step 11: from here on, every tool that changes something checks the
  // caller's write limit first (src/write-limit.ts). Must run before any
  // tool is registered.
  limitWrites(server, tenant);
  // Step 16: every tool, resource read and extension method needs the right
  // OAuth scope in the token (src/scopes.ts). Also before any tool.
  requireToolScopes(server);
  // Step 20: every tool call is checked against the company's plan and this
  // month's usage, after the scope check (a refused call costs nothing) and
  // before the tool runs (src/usage.ts). Before any tool, like the others.
  meterTools(server, tenant);
  // Step 16: a confirmed action's result says it was confirmed (src/confirm.ts).
  reportConfirmations(server);

  // Step 10: Skills over MCP. Attached before any request is handled (the
  // SDK requires it), and built for THIS caller, like every tool below.
  skillsExtension(tenant).attach(server);

  // Step 14: the Tasks extension (src/tasks.ts): announced in server/discover,
  // and tasks/get answers for this caller only.
  registerTasks(server, tenant);

  // Step 15: the Events extension (src/event-methods.ts): announced in
  // server/discover; events/poll, events/subscribe and friends answer for
  // this caller's company only.
  registerEvents(server, tenant);

  // Step 09: the chat widgets (MCP Apps). Each one is a ui:// resource the
  // host reads and draws in a sandboxed frame; a tool names the widget it
  // wants in _meta.ui.resourceUri (registerAppTool below). The page is the
  // same for every company: it holds no data. The data arrives later, from
  // the tool's result, which ran under this caller's company.
  for (const w of widgets) {
    registerAppResource(server, w.title, w.uri, { description: w.description }, async () => ({
      contents: [{ uri: w.uri, mimeType: RESOURCE_MIME_TYPE, text: w.html }],
    }));
  }

  // The tools, one module per area (src/tools/).
  registerSalesTools(server, tenant);
  registerOrderTools(server, tenant);
  registerEventTools(server, tenant);
  registerImportTools(server, tenant);
  registerReportTools(server, tenant, confirmations);
  registerDraftTools(server, tenant, confirmations);
  registerCompanyTools(server, tenant, confirmations);
  registerKnowledgeTools(server, tenant, confirmations);
  registerDashboardTools(server, tenant);
  registerBillingTools(server, tenant);

  return server;
}

// Module scope: created once when the Worker starts and shared by all
// requests. That is safe because it holds only configuration, no request data.
// The sales data lives in Neon (reached through env.HYPERDRIVE), never in this module's
// memory, because each request may be answered by a different copy of the
// Worker.
const handler = createMcpHandler(createServer, { route: "/mcp", allowedOriginHostnames: allowedOrigins() });

// Step 16: which web pages may call /mcp. The MCP transport spec: a request
// whose Origin header is present and not allowed gets 403, which stops a
// web page from reaching the server through a DNS-rebinding trick.
// - No Origin at all is fine: Claude and ChatGPT call from their own
//   servers, and server-to-server requests send none.
// - claude.ai and chatgpt.com (their web apps), and this server itself.
// - localhost only while developing (the MCP Inspector runs in a browser).
// Checked BEFORE the token, so a page we don't allow learns nothing, not
// even whether its token would have worked.
function allowedOrigins(): string[] {
  const self = new URL(env.BETTER_AUTH_URL).hostname;
  const local = self === "localhost" || self === "127.0.0.1" ? localhostAllowedOrigins() : [];
  return ["claude.ai", "chatgpt.com", self, ...local];
}

// /mcp only answers requests that carry a valid access token from our own
// auth server: signature (our /jwks keys, read in-process), issuer, expiry,
// and audience = this server's /mcp URL, so a token minted for any other
// server is refused. With no or a bad token, requireMcpAuth answers 401 with
//   WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"
// which is how Claude and ChatGPT find out where to sign the user in.
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    // The tenant context, once per request: company from the token,
    // membership, role and tier fresh from D1.
    const requestId = requestIdFor(request);
    const resolved = await resolveTenant(claims as AccessTokenClaims, requestId);
    if (!resolved.ok) {
      // Valid token, but no access: either the user has left (or been removed
      // from) the company it was issued for, or the company is missing from
      // the tenant registry. 403: signing in again won't help here.
      const message =
        resolved.reason === "not_a_member"
          ? "You are no longer a member of the company this connection was made for. Reconnect and choose another company."
          : "This company's account is not set up on this server yet. Contact Stockroom support.";
      console.error(JSON.stringify({ event: "tenant_refused", reason: resolved.reason, requestId }));
      return Response.json({ jsonrpc: "2.0", error: { code: -32003, message }, id: null }, { status: 403 });
    }
    // Step 16: a ceiling on ALL calls per person (reads included), against
    // a runaway script or a stolen token. Cloudflare's rate-limiting binding:
    // counted per Cloudflare location, so it is approximate, which is fine
    // for "stop a flood"; the exact per-person write limit (step 11) and the
    // AI search limit (src/tools/knowledge.ts) sit under it.
    const { success } = await env.MCP_CALLS.limit({ key: tenantKey(resolved.ctx, "user", resolved.ctx.userId, "mcp-calls") });
    if (!success) {
      logEvent(resolved.ctx, "rate_limited", { scope: "mcp_calls" });
      return Response.json(
        { jsonrpc: "2.0", error: { code: -32029, message: "Rate limit reached (429): at most 300 calls a minute per person. Wait a minute, then try again." }, id: null },
        { status: 429, headers: { "Retry-After": "60" } },
      );
    }
    const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    return handler.fetch(request, { authInfo: toAuthInfo(token, claims as AccessTokenClaims, resolved.ctx) });
  },
  {
    resource: `${env.BETTER_AUTH_URL}/mcp`,
    // Step 16: the 401 also names the scopes to ask for, the first place the
    // MCP spec tells a client to look (before scopes_supported).
    challengeScopes: Object.values(SCOPES),
  },
);

// Step 11: the Durable Object class must be exported from the Worker's main
// module, so Cloudflare can find it by the class_name in wrangler.jsonc.
export { UserState } from "./user-state";
// Step 20: the company usage meter, bound as COMPANY_USAGE.
export { CompanyUsage } from "./usage";
// Step 13: the report Workflow class, bound as SALES_REPORT in wrangler.jsonc.
export { SalesReportWorkflow } from "./sales-report";

export default {
  // Step 12: the second door into this Worker. Cloudflare calls it with
  // batches from the order-imports queue and from its dead-letter queue
  // (src/import-consumer.ts); /mcp is never involved.
  // Step 15: the events queue (and its dead-letter queue) goes to the
  // webhook delivery consumer (src/webhooks.ts).
  async queue(batch: MessageBatch<ImportMessage | EventMessage>): Promise<void> {
    // Step 17: a span for the batch, and one log line naming the queue, the
    // batch size and every request that sent a message in it, so a search
    // for a tool call's requestId finds the consumer run too.
    const requestIds = [...new Set(batch.messages.map((m) => (m.body as { tenant?: { requestId?: string } }).tenant?.requestId).filter(Boolean))];
    console.log(JSON.stringify({ event: "queue_batch", queue: batch.queue, size: batch.messages.length, requestIds: requestIds.slice(0, 20) }));
    await span("queue consume", { "messaging.system": "cloudflare_queues", "messaging.destination.name": batch.queue, "messaging.batch.message_count": batch.messages.length }, async () => {
      if (batch.queue.startsWith(EVENTS_QUEUE)) await consumeEvents(batch as MessageBatch<EventMessage>);
      else await consumeImports(batch as MessageBatch<ImportMessage>);
    });
  },
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const { pathname } = new URL(request.url);
    // Step 20: the billing page's API and Stripe's webhook (src/billing-routes.ts).
    if (pathname.startsWith("/api/billing/") || pathname === "/api/stripe/webhook") {
      return (await billingRoutes(request)) ?? new Response("Not Found", { status: 404 });
    }
    // Better Auth: its API (sign-in, OAuth authorize/token, JWKS) lives under
    // /api/auth, and the discovery documents MCP clients look for live at the
    // root: /.well-known/oauth-authorization-server and
    // /.well-known/oauth-protected-resource/mcp. The plugins answer both.
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return auth.handler(withDefaultScopes(request));
    }
    if (pathname === "/mcp") return originValidationResponse(request, allowedOrigins()) ?? protectedMcp(request);
    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env, ImportMessage | EventMessage>;
