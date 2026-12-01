// Step 05: read-only questions about the sales data (schema, the ten business questions, the design comparison).
// Registered for ONE caller: `tenant` comes from the verified token (src/platform/tenant.ts).
import type { TenantContext } from "../../platform/tenant";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { aboutQuestion, answerQuestion, compareDesigns, COMPARISONS, describeSchema, QUESTIONS, type Comparison, type Question } from "../sales";
import { readOnly, databaseUnavailable, table, isoDate, preview } from "../../platform/server";

// The ten questions, each with one line on what it answers, so the model
// can pick the right one from the description alone.
const questionList = QUESTIONS.map((q) => `${q}: ${aboutQuestion(q)}`).join("\n");

export function registerSalesTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describes the company's sales database: each table, what it holds, its columns and types, its primary key, foreign keys (how tables link), unique keys and check rules, and how many rows the user's company has in it. " +
        "Use it when the user asks how the data is organized, what a table or column means, or why the design is normalized. " +
        "Set include_staging to also describe staging.flat_sales, the raw spreadsheet the tables were built from. " +
        "It returns the design, not the data; for numbers use get_sales_summary or answer_business_question.",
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
        const tables = await describeSchema(tenant, include_staging);
        const text = tables
          .map((t) => `${t.table} (${t.rowsForYourCompany} rows): ${t.purpose}\n  key ${t.primaryKey}${t.foreignKeys.length ? `\n  ${t.foreignKeys.join("\n  ")}` : ""}`)
          .join("\n");
        return { content: [{ type: "text", text }], structuredContent: { tables } };
      } catch (error) {
        return databaseUnavailable("describe_schema", tenant, error);
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answers one of seven fixed questions about the user's company's sales, from the normalized sales tables. Pick the question that matches what the user asked:\n" +
        questionList +
        "\nAmounts are in Pakistani rupees (PKR) and revenue uses the price actually charged on each order. " +
        "Use from and to (YYYY-MM-DD, both inclusive) to limit the period, and limit for how many rows to return. " +
        // Step 10: revenue by month, best sellers and biggest customers live
        // only in get_sales_summary now (one question, one tool).
        "For revenue by month, best-selling products or biggest customers, use get_sales_summary. " +
        "If the user's question is none of these, say so instead of guessing; this tool never runs other queries.",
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
        const answer = await answerQuestion(tenant, { question: question as Question, from, to, limit });
        const period = from || to ? ` (${from ?? "start"} to ${to ?? "now"})` : "";
        const text = answer.rows.length
          ? `${question}${period}: ${answer.about}\n${preview(answer.rows)}${answer.truncated ? `\nMore rows exist; raise limit (max 50) to see them.` : ""}`
          : `${question}${period}: no rows. Your company has no sales data in this period.`;
        return {
          content: [{ type: "text", text }],
          structuredContent: { question, about: answer.about, from: from ?? null, to: to ?? null, rows: answer.rows, truncated: answer.truncated },
        };
      } catch (error) {
        return databaseUnavailable("answer_business_question", tenant, error);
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
        const result = await compareDesigns(tenant, comparison as Comparison);
        const text = `${result.finding}\n\nFlat spreadsheet:\n${preview(result.flat, 8) || "(nothing)"}\n\nNormalized tables:\n${preview(result.normalized, 8) || "(nothing)"}`;
        return { content: [{ type: "text", text }], structuredContent: { ...result } };
      } catch (error) {
        return databaseUnavailable("compare_designs", tenant, error);
      }
    },
  );
}
