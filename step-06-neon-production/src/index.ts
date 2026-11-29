import { McpServer, type McpRequestContext } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { listCompanyMembers, MEMBER_LIST_LIMIT } from "./company";
import {
  aboutQuestion,
  answerQuestion,
  compareDesigns,
  COMPARISONS,
  describeSchema,
  QUESTIONS,
  type Comparison,
  type Question,
} from "./sales";
import { createOrder, listOrders, salesSummary, SUMMARY_GROUPS, type SummaryGroup } from "./orders";
import { describeDbError } from "./db";
import { requireMcpAuth } from "@better-auth/mcp";
import { auth } from "./auth/auth";
import { callerFrom, resolveCaller, toAuthInfo, type AccessTokenClaims, type Caller } from "./auth/caller";

// Hints for the client. Only create_order changes anything, and it only
// ADDS an order (it never overwrites or deletes), so it is not destructive;
// calling it twice could add two orders, so it is not idempotent. No tool
// reaches outside Stockroom's own database.
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
const addsRecord = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

// What every sales tool returns when Postgres itself fails (Neon asleep and
// slow to wake, a network blip, a timeout). The model gets a plain next step;
// the real error goes to the Worker's logs for us, not to the model, because
// it can carry internal detail (table names, hosts) the model can't act on.
//
// The log line holds the tool, the company and the Postgres error code only
// (book lesson 19.10, gap 6): never rows, SQL, parameters or the connection
// string, because logs are read by more people than the data is.
function databaseUnavailable(tool: string, orgId: string, error: unknown) {
  console.error(JSON.stringify({ event: "database_call_failed", tool, orgId, ...describeDbError(error) }));
  return {
    content: [
      { type: "text" as const, text: "The sales database could not be reached just now. Nothing was changed. Try the same call again in a moment." },
    ],
    isError: true,
  };
}

// A table cell as the tools return it.
const cell = z.union([z.string(), z.number(), z.null()]);
const table = z.array(z.record(z.string(), cell));

// The ten questions, each with one line on what it answers, so the model
// can pick the right one from the description alone.
const questionList = QUESTIONS.map((q) => `${q}: ${aboutQuestion(q)}`).join("\n");

// A calendar date. The regex keeps the shape; the refine rejects 2026-02-31.
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD, such as 2026-03-01.")
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value), "Not a real calendar date.");

// A short text version of a result table for the content block: the first
// rows as "key: value" lines. The full rows are in structuredContent.
function preview(rows: object[], max = 12): string {
  const shown = rows.slice(0, max).map((row) => "- " + Object.entries(row).map(([k, v]) => `${k}: ${v}`).join(", "));
  return [...shown, ...(rows.length > max ? [`(and ${rows.length - max} more rows in the structured result)`] : [])].join("\n");
}

// Request scope: the handler calls this factory for EVERY request, so each
// request gets its own McpServer and nothing leaks from one caller to another.
//
// `caller` is who this request is for (user, company, role), resolved from
// the verified token before the server is built. Every tool below closes
// over it, so no tool ever takes a user or company ID as input.
function createServer({ authInfo }: McpRequestContext): McpServer {
  const caller: Caller = callerFrom(authInfo);
  const server = new McpServer({ name: "learn-mcp-step-06", version: "1.0.0" });

  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describes the company's sales database: each table, what it holds, its columns and types, its primary key, foreign keys (how tables link), unique keys and check rules, and how many rows the user's company has in it. " +
        "Use it when the user asks how the data is organized, what a table or column means, or why the design is normalized. " +
        "Set include_staging to also describe staging.flat_sales, the raw spreadsheet the tables were built from. " +
        "It returns the design, not the data; use answer_business_question for numbers.",
      inputSchema: z.object({
        include_staging: z
          .boolean()
          .default(false)
          .describe("Also describe staging.flat_sales, the original flat spreadsheet. Default false."),
      }),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            table: z.string().describe("The table name."),
            purpose: z.string().describe("What one row of this table is."),
            rowsForYourCompany: z.number().describe("How many rows the user's company has in this table."),
            columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
            primaryKey: z.string().describe("The primary key, as Postgres defines it."),
            foreignKeys: z.array(z.string()).describe("Each foreign key and the table it points to."),
            uniqueKeys: z.array(z.string()).describe("Columns that may not repeat within a company."),
            checks: z.array(z.string()).describe("Rules every row must pass."),
          }),
        ),
      }),
      annotations: readOnly,
    },
    async ({ include_staging }) => {
      try {
        const tables = await describeSchema(caller.orgId, include_staging);
        const text = tables
          .map((t) => `${t.table} (${t.rowsForYourCompany} rows): ${t.purpose}\n  key ${t.primaryKey}${t.foreignKeys.length ? `\n  ${t.foreignKeys.join("\n  ")}` : ""}`)
          .join("\n");
        return { content: [{ type: "text", text }], structuredContent: { tables } };
      } catch (error) {
        return databaseUnavailable("describe_schema", caller.orgId, error);
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answers one of ten fixed questions about the user's company's sales, from the normalized sales tables. Pick the question that matches what the user asked:\n" +
        questionList +
        "\nAmounts are in Pakistani rupees (PKR) and revenue uses the price actually charged on each order. " +
        "Use from and to (YYYY-MM-DD, both inclusive) to limit the period, and limit for how many rows to return. " +
        "If the user's question isn't one of these, say so instead of guessing; this tool never runs other queries.",
      inputSchema: z.object({
        question: z.enum(QUESTIONS).describe("Which question to answer. See the list in the tool description."),
        from: isoDate.optional().describe("First day to include, YYYY-MM-DD. Leave out for no lower bound."),
        to: isoDate.optional().describe("Last day to include, YYYY-MM-DD. Leave out for no upper bound (today, for lapsed_customers)."),
        limit: z.number().int().min(1).max(50).default(10).describe("Most rows to return, 1 to 50. Default 10."),
      }),
      outputSchema: z.object({
        question: z.string().describe("The question that was answered."),
        about: z.string().describe("What the rows show."),
        from: z.string().nullable().describe("First day included, or null for none."),
        to: z.string().nullable().describe("Last day included, or null for none."),
        rows: table.describe("The answer, one object per row."),
        truncated: z.boolean().describe("True if there were more rows than the limit."),
      }),
      annotations: readOnly,
    },
    async ({ question, from, to, limit }) => {
      if (from && to && from > to) {
        return {
          content: [{ type: "text", text: `The period is empty: from (${from}) is after to (${to}). Swap them or pick another range.` }],
          isError: true,
        };
      }
      try {
        const answer = await answerQuestion(caller.orgId, { question: question as Question, from, to, limit });
        const period = from || to ? ` (${from ?? "start"} to ${to ?? "now"})` : "";
        const text = answer.rows.length
          ? `${question}${period}: ${answer.about}\n${preview(answer.rows)}${answer.truncated ? `\nMore rows exist; raise limit (max 50) to see them.` : ""}`
          : `${question}${period}: no rows. Your company has no sales data in this period.`;
        return {
          content: [{ type: "text", text }],
          structuredContent: { question, about: answer.about, from: from ?? null, to: to ?? null, rows: answer.rows, truncated: answer.truncated },
        };
      } catch (error) {
        return databaseUnavailable("answer_business_question", caller.orgId, error);
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare flat and normalized designs",
      description:
        "Runs the same check against the old flat spreadsheet (staging.flat_sales) and the normalized tables, and reports what differs and why. " +
        "Use it when the user asks why the spreadsheet was a problem, why a customer had two cities or names, why a product was spelled two ways, why totals didn't match, or what normalization fixed. Comparisons:\n" +
        "customer_details: customers with more than one name or city in the spreadsheet.\n" +
        "product_names: products spelled more than one way.\n" +
        "category_buyers: categories with more than one buyer.\n" +
        "revenue_by_product: the spreadsheet's revenue report against the normalized one, and the gap.",
      inputSchema: z.object({
        comparison: z.enum(COMPARISONS).describe("Which comparison to run. See the list in the tool description."),
      }),
      outputSchema: z.object({
        comparison: z.string().describe("The comparison that was run."),
        finding: z.string().describe("What differs between the designs, and which rule (1NF, 2NF, 3NF) explains it."),
        flat: table.describe("What the flat spreadsheet shows."),
        normalized: table.describe("What the normalized tables show for the same thing."),
      }),
      annotations: readOnly,
    },
    async ({ comparison }) => {
      try {
        const result = await compareDesigns(caller.orgId, comparison as Comparison);
        const text = `${result.finding}\n\nFlat spreadsheet:\n${preview(result.flat, 8) || "(nothing)"}\n\nNormalized tables:\n${preview(result.normalized, 8) || "(nothing)"}`;
        return { content: [{ type: "text", text }], structuredContent: { ...result } };
      } catch (error) {
        return databaseUnavailable("compare_designs", caller.orgId, error);
      }
    },
  );

  server.registerTool(
    "list_orders",
    {
      title: "List orders",
      description:
        "Lists the user's company's sales orders, newest first, one page at a time: order number, date, customer, city, number of lines, units and total (PKR). " +
        "Filter by period (from, to: YYYY-MM-DD, inclusive), by customer (part of the name, or the exact email) and by product (part of the name, or the exact SKU). " +
        "total_matching says how many orders match in all. If next_cursor is not null, more orders exist: call again with the SAME filters and cursor set to next_cursor for the next page. " +
        "Show the user a page and ask before fetching many more. For totals, use get_sales_summary instead of paging through everything.",
      inputSchema: z.object({
        from: isoDate.optional().describe("First order date to include, YYYY-MM-DD."),
        to: isoDate.optional().describe("Last order date to include, YYYY-MM-DD."),
        customer: z.string().trim().min(2).max(120).optional().describe("Part of the customer's name (any case), or their exact email."),
        product: z.string().trim().min(2).max(120).optional().describe("Part of a product name (any case), or its exact SKU, such as OIL-CAN-5. Matches orders with at least one such line."),
        limit: z.number().int().min(1).max(50).default(20).describe("Orders per page, 1 to 50. Default 20."),
        cursor: z.string().max(200).optional().describe("next_cursor from the previous page of the same search. Leave out for the first page."),
      }),
      outputSchema: z.object({
        orders: z.array(
          z.object({
            order_number: z.string().describe("The order number, such as SO-1170."),
            order_date: z.string().describe("YYYY-MM-DD."),
            customer: z.string(),
            city: z.string(),
            lines: z.number().describe("How many different products are on the order."),
            units: z.number().describe("Total quantity across all lines."),
            total: z.number().describe("Order total in PKR, at the prices charged."),
          }),
        ),
        total_matching: z.number().describe("How many orders match the filters, across all pages."),
        next_cursor: z.string().nullable().describe("Pass as cursor to get the next page; null on the last page."),
      }),
      annotations: readOnly,
    },
    async ({ from, to, customer, product, limit, cursor }) => {
      if (from && to && from > to) {
        return { content: [{ type: "text", text: `The period is empty: from (${from}) is after to (${to}). Swap them or pick another range.` }], isError: true };
      }
      try {
        const result = await listOrders(caller.orgId, { from, to, customer, product, limit, cursor });
        if (!result.ok) return { content: [{ type: "text", text: result.message }], isError: true };
        const { orders, total_matching, next_cursor } = result;
        const text = orders.length
          ? `Showing ${orders.length} of ${total_matching} matching order(s), newest first.\n${preview(orders, 20)}` +
            (next_cursor ? `\nMore orders: call list_orders again with the same filters and cursor "${next_cursor}".` : "\nThat is the last page.")
          : "No orders match these filters in your company.";
        return { content: [{ type: "text", text }], structuredContent: { orders, total_matching, next_cursor } };
      } catch (error) {
        return databaseUnavailable("list_orders", caller.orgId, error);
      }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Totals for the user's company's sales over a period: number of orders, revenue and average order value, plus revenue broken down by month, by product or by customer (group_by). " +
        "Use it for questions like 'how did we do this quarter', 'what sold best in March' or 'who are our biggest customers'. " +
        "Amounts are in PKR at the prices actually charged. from and to are YYYY-MM-DD, inclusive; leave them out for all time.",
      inputSchema: z.object({
        group_by: z.enum(SUMMARY_GROUPS).default("month").describe("month (calendar months, oldest first), product (best sellers first) or customer (biggest first)."),
        from: isoDate.optional().describe("First day to include, YYYY-MM-DD."),
        to: isoDate.optional().describe("Last day to include, YYYY-MM-DD."),
        limit: z.number().int().min(1).max(50).default(12).describe("Most groups to return, 1 to 50. Default 12."),
      }),
      outputSchema: z.object({
        group_by: z.string(),
        from: z.string().nullable(),
        to: z.string().nullable(),
        totals: z.object({
          orders: z.number(),
          revenue: z.number().describe("PKR."),
          average_order_value: z.number().describe("PKR."),
          first_order: z.string().nullable(),
          last_order: z.string().nullable(),
        }),
        groups: table.describe("One row per month, product or customer."),
        truncated: z.boolean().describe("True if there were more groups than the limit."),
      }),
      annotations: readOnly,
    },
    async ({ group_by, from, to, limit }) => {
      if (from && to && from > to) {
        return { content: [{ type: "text", text: `The period is empty: from (${from}) is after to (${to}). Swap them or pick another range.` }], isError: true };
      }
      try {
        const summary = await salesSummary(caller.orgId, { group_by: group_by as SummaryGroup, from, to, limit });
        const { totals } = summary;
        const period = from || to ? `${from ?? "start"} to ${to ?? "now"}` : "all time";
        const text = totals.orders
          ? `Sales, ${period}: ${totals.orders} orders, ${totals.revenue} PKR revenue, ${totals.average_order_value} PKR average order.\nBy ${group_by}:\n${preview(summary.groups)}` +
            (summary.truncated ? `\nMore ${group_by} rows exist; raise limit (max 50).` : "")
          : `No sales in your company for ${period}.`;
        return { content: [{ type: "text", text }], structuredContent: { group_by, from: from ?? null, to: to ?? null, ...summary } };
      } catch (error) {
        return databaseUnavailable("get_sales_summary", caller.orgId, error);
      }
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Record a sales order",
      description:
        "Records a new sales order for the user's company: one existing customer (by email) and one or more lines of existing products (by SKU) with quantities. " +
        "Each line is charged today's list price, and the whole order is saved or nothing is. Returns the new order number, lines and total (PKR). " +
        "Confirm the customer, products and quantities with the user before calling. It cannot create customers or products. " +
        "If the same order (customer, date and lines) was recorded in the last 10 minutes, it returns that order with duplicate: true instead of adding a second one; set allow_duplicate only if the user really wants two identical orders.",
      inputSchema: z.object({
        customer_email: z.string().trim().toLowerCase().email().max(254).describe("The existing customer's email, such as orders@alnoor-mart.pk."),
        order_date: isoDate.optional().describe("The order date, YYYY-MM-DD. Default: today (UTC). Can't be in the future."),
        items: z
          .array(
            z.object({
              sku: z.string().trim().toUpperCase().regex(/^[A-Z0-9][A-Z0-9-]{1,39}$/, "A SKU is letters, digits and dashes, such as OIL-CAN-5.").describe("The product's SKU."),
              quantity: z.number().int().min(1).max(100000).describe("Units, 1 to 100000."),
            }),
          )
          .min(1)
          .max(25)
          .refine((items) => new Set(items.map((i) => i.sku)).size === items.length, "Each SKU may appear once; add the quantities together instead.")
          .describe("The order lines, 1 to 25, each SKU once."),
        allow_duplicate: z.boolean().default(false).describe("Only true if the user confirmed they want a second, identical order."),
      }),
      outputSchema: z.object({
        order_number: z.string(),
        order_date: z.string(),
        customer: z.string(),
        city: z.string(),
        lines: z.array(z.object({ sku: z.string(), name: z.string(), quantity: z.number(), unit_price: z.number(), line_total: z.number() })),
        total: z.number().describe("PKR."),
        duplicate: z.boolean().describe("True if this is an identical order recorded in the last 10 minutes, returned instead of a new one."),
      }),
      annotations: addsRecord,
    },
    async ({ customer_email, order_date, items, allow_duplicate }) => {
      const today = new Date().toISOString().slice(0, 10);
      // One day of slack: in Pakistan (UTC+5) it is already tomorrow for
      // five hours of each UTC day.
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      const date = order_date ?? today;
      if (date > tomorrow) {
        return { content: [{ type: "text", text: `The order date ${date} is in the future. Use today (${today}) or an earlier date.` }], isError: true };
      }
      try {
        const result = await createOrder(caller.orgId, caller.userId, { customer_email, order_date: date, items, allow_duplicate });
        if (!result.ok) return { content: [{ type: "text", text: result.message }], isError: true };
        const o = result.order;
        const head = o.duplicate
          ? `Not recorded again: ${o.order_number} for ${o.customer} on ${o.order_date} is the same order, recorded a few minutes ago.`
          : `Recorded ${o.order_number} for ${o.customer} (${o.city}) on ${o.order_date}.`;
        const text = `${head}\n${o.lines.map((l) => `- ${l.quantity} x ${l.name} (${l.sku}) at ${l.unit_price} = ${l.line_total} PKR`).join("\n")}\nTotal: ${o.total} PKR.`;
        return { content: [{ type: "text", text }], structuredContent: { ...o } };
      } catch (error) {
        return databaseUnavailable("create_order", caller.orgId, error);
      }
    },
  );

  // Admin only: shows the role check at work. The role comes from the
  // member table on this very request (src/auth/caller.ts), so a demoted
  // admin loses this tool on their next call.
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "Lists the people in the user's company (the one they connected with), with each person's name, email, role (admin or member) and when they joined. " +
        `Only company admins may use it; for anyone else it returns a permission error. Shows at most ${MEMBER_LIST_LIMIT} people.`,
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(
          z.object({
            name: z.string().describe("The person's name."),
            email: z.string().describe("The person's email address."),
            role: z.string().describe("Their role in the company: admin or member."),
            joinedAt: z.string().describe("When they joined the company, in ISO 8601 (UTC)."),
          }),
        ),
      }),
      annotations: readOnly,
    },
    async () => {
      if (caller.role !== "admin") {
        // The MCP version of HTTP 403: the caller is known, but not allowed.
        // A tool error (not a protocol error) so the model can explain it.
        return {
          content: [
            {
              type: "text",
              text: "Permission denied (403): only company admins can list members, and your role in this company is member. Ask an admin of your company.",
            },
          ],
          isError: true,
        };
      }
      let members: Awaited<ReturnType<typeof listCompanyMembers>>;
      try {
        members = await listCompanyMembers(caller.orgId);
      } catch (error) {
        console.error("list_company_members failed", error);
        return {
          content: [{ type: "text", text: "The company directory is unavailable right now. Try again in a moment." }],
          isError: true,
        };
      }
      const lines = members.map((m) => `- ${m.name} <${m.email}>: ${m.role}`);
      return {
        content: [{ type: "text", text: `${members.length} member(s) in your company:\n${lines.join("\n")}` }],
        structuredContent: { members },
      };
    },
  );

    return server;
}

// Module scope: created once when the Worker starts and shared by all
// requests. That is safe because it holds only configuration, no request data.
// The sales data lives in Neon (reached through env.HYPERDRIVE), never in this module's
// memory, because each request may be answered by a different copy of the
// Worker.
const handler = createMcpHandler(createServer, { route: "/mcp" });

// /mcp only answers requests that carry a valid access token from our own
// auth server: signature (our /jwks keys, read in-process), issuer, expiry,
// and audience = this server's /mcp URL, so a token minted for any other
// server is refused. With no or a bad token, requireMcpAuth answers 401 with
//   WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"
// which is how Claude and ChatGPT find out where to sign the user in.
const protectedMcp = requireMcpAuth(
  auth,
  async (request, claims) => {
    const caller = await resolveCaller(claims as AccessTokenClaims);
    if (!caller) {
      // Valid token, but the user has left (or been removed from) the
      // company it was issued for. 403: signing in again won't help here.
      return Response.json(
        {
          jsonrpc: "2.0",
          error: { code: -32003, message: "You are no longer a member of the company this connection was made for. Reconnect and choose another company." },
          id: null,
        },
        { status: 403 },
      );
    }
    const token = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    return handler.fetch(request, { authInfo: toAuthInfo(token, claims as AccessTokenClaims, caller) });
  },
  { resource: `${env.BETTER_AUTH_URL}/mcp` },
);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> | Response {
    const { pathname } = new URL(request.url);
    // Better Auth: its API (sign-in, OAuth authorize/token, JWKS) lives under
    // /api/auth, and the discovery documents MCP clients look for live at the
    // root: /.well-known/oauth-authorization-server and
    // /.well-known/oauth-protected-resource/mcp. The plugins answer both.
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }
    if (pathname === "/mcp") return protectedMcp(request);
    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
