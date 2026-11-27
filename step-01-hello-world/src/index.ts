import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

// Request scope: the handler calls this factory for EVERY request, so each
// request gets its own McpServer and nothing leaks from one caller to another.
function createServer(): McpServer {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });

  // The name, description and schema are all the model sees when it decides
  // which tool to call, so they are written for the model, like a prompt.
  server.registerTool(
    "greet",
    {
      title: "Greet a person",
      description:
        "Returns a short, friendly greeting for one person by name. " +
        "Use it when the user asks to greet or say hello to someone. " +
        "It does not report the time or date; use get_time for that.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .describe("The name of the person to greet, for example \"Ayesha\"."),
      }),
      outputSchema: z.object({
        greeting: z.string().describe("The greeting text."),
      }),
      // Read-only: it changes nothing. Closed world: it calls no outside service.
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Returns the current date and time in one timezone. " +
        "Use it when the user asks what time or date it is, now, anywhere in the world. " +
        "It does not convert a given time between timezones or do date arithmetic.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .optional()
          .describe(
            "An IANA timezone name such as \"Asia/Karachi\" or \"America/New_York\". " +
              "Defaults to \"UTC\" when omitted.",
          ),
      }),
      outputSchema: z.object({
        timezone: z.string().describe("The IANA timezone the time is reported in."),
        iso: z.string().describe("The same instant in ISO 8601 (UTC)."),
        formatted: z.string().describe("The local date and time, written out for a person."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    },
    async ({ timezone = "UTC" }) => {
      // The clock is read inside the handler, per call. Read at module scope,
      // it would be frozen at the moment the isolate started.
      const now = new Date();

      let formatted: string;
      try {
        formatted = new Intl.DateTimeFormat("en-US", {
          timeZone: timezone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);
      } catch {
        // A wrong timezone is the caller's mistake, not a crash. Returning
        // isError lets the model read the message and try again.
        return {
          content: [
            {
              type: "text",
              text:
                `"${timezone}" is not a valid IANA timezone. ` +
                "Use a name like \"Asia/Karachi\" or \"Europe/London\", or omit it for UTC.",
            },
          ],
          isError: true,
        };
      }

      const result = { timezone, iso: now.toISOString(), formatted };
      return {
        content: [{ type: "text", text: `It is ${formatted} (${timezone}).` }],
        structuredContent: result,
      };
    },
  );

  return server;
}

// Module scope: created once when the Worker starts and shared by all
// requests. That is safe because it holds only configuration, no request data.
const handler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> | Response {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
