// Step 17: seeing what the server did, after the fact.
//
// Two things, both read in the Cloudflare dashboard (Workers Logs and traces,
// switched on in wrangler.jsonc):
//
// 1. One log line per tool call (traceTools). Same shape for every tool, so it
//    can be searched and counted: which tool, for which company and person,
//    in which request, how long, what happened. Never argument values, tool
//    output, emails, names or tokens: only the argument NAMES, like the audit
//    log (step 16). The keys orgId, userId and requestId are the same ones
//    every other log line uses (logEvent in src/platform/tenant.ts), and the same
//    requestId rides in every queue message and Workflow run (the tenant
//    envelope, steps 12 and 13). So searching one requestId shows the tool
//    call, the queue consumer and the Workflow steps it caused, even though
//    Cloudflare traces them as separate invocations.
//
// 2. Custom spans (span, src/platform/spans.ts) around the calls that leave the Worker and that
//    Cloudflare does not trace on its own: a Neon transaction, a queue send,
//    a Workflow start. Attribute names follow OpenTelemetry's conventions
//    (db.*, messaging.*), so the traces read the same in any OpenTelemetry
//    tool if we ever export them (step 18 or later).
//
// The difference from the audit log: the audit log is a business record in
// Neon, kept, shown to the company's admins, and covers changes. These are
// operational: every call, for us (the operator), and they expire.
import { tracing } from "cloudflare:workers";
import type { McpServer } from "@modelcontextprotocol/server";
import { outcomeOf } from "./audit";
import type { TenantContext } from "./tenant";

export { span } from "./spans";

type Result = Parameters<typeof outcomeOf>[0];

// What one tool-call log line holds. Exported for the test that checks no
// line carries more than this.
export interface ToolCallLine {
  event: "tool_call";
  tool: string;
  orgId: string;
  userId: string;
  requestId: string;
  client: string;
  durationMs: number;
  outcome: ReturnType<typeof outcomeOf> | "threw";
  errorType?: string;
  argNames: string[];
}

// Installed FIRST in createServer, so it wraps everything else (the audit
// log, the write limit, the scopes): the time and outcome it records are what
// the client saw, including a refusal from any of them, and a throw.
export function traceTools(server: McpServer, tenant: TenantContext, clientId: string): void {
  const register = server.registerTool.bind(server);
  const wrapped = (name: string, config: unknown, handler: (...args: never[]) => unknown) => {
    const traced = (...args: never[]) =>
      tracing.enterSpan(`tool ${name}`, async (s) => {
        s.setAttributes({
          "mcp.method.name": "tools/call",
          "gen_ai.tool.name": name,
          "stockroom.org_id": tenant.orgId,
          "enduser.id": tenant.userId,
          "stockroom.request_id": tenant.requestId,
        });
        const input = args[0] as unknown;
        const line: ToolCallLine = {
          event: "tool_call",
          tool: name,
          orgId: tenant.orgId,
          userId: tenant.userId,
          requestId: tenant.requestId,
          // The client's id is a public URL (https://claude.ai/oauth/...), not a secret.
          client: clientId.slice(0, 200),
          durationMs: 0,
          outcome: "ok",
          argNames: input && typeof input === "object" ? Object.keys(input).sort().slice(0, 20) : [],
        };
        const started = Date.now();
        try {
          const result = (await handler(...args)) as Result;
          line.outcome = outcomeOf(result);
          return result;
        } catch (error) {
          line.outcome = "threw";
          line.errorType = error instanceof Error ? error.name : "unknown";
          throw error;
        } finally {
          // Workers freezes the clock during a request's CPU work and moves
          // it on at I/O, so this is time spent waiting on Neon, queues and
          // the like, which is what makes a tool slow.
          line.durationMs = Date.now() - started;
          s.setAttribute("stockroom.outcome", line.outcome);
          if (line.errorType) s.setAttribute("error.type", line.errorType);
          // The level says how to read it: info when it worked, warn when the
          // tool answered with an error, error when it threw.
          const write = line.outcome === "threw" ? console.error : line.outcome === "ok" ? console.log : console.warn;
          write(JSON.stringify(line));
        }
      });
    return register(name, config as never, traced as never);
  };
  server.registerTool = wrapped as typeof server.registerTool;
}
