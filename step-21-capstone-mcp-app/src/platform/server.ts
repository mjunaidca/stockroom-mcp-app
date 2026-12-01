// Helpers every tool module uses: client hints, the error replies the model
// reads, and the small schemas several tools share.
import { z } from "zod";
import { describeDbError } from "./db";
import { logEvent, type Role, type TenantContext } from "./tenant";

// Hints for the client. A tool that only ADDS a record (never overwrites or
// deletes) is not destructive; calling it twice could add two records, so it
// is not idempotent. No tool reaches outside Stockroom's own database.
export const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
export const addsRecord = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;

// What every tool returns when Postgres itself fails (Neon asleep and
// slow to wake, a network blip, a timeout). The model gets a plain next step;
// the real error goes to the Worker's logs for us, not to the model, because
// it can carry internal detail (table names, hosts) the model can't act on.
//
// The log line holds the tool, the company and the Postgres error code only
// (book lesson 19.10, gap 6): never rows, SQL, parameters or the connection
// string, because logs are read by more people than the data is.
//
// Review fix (step 20, since step 06): not every database error is worth a
// retry. Postgres error classes 22 (data exception: a value out of range, a
// bad date) and 23 (integrity: a duplicate key, a missing reference, a check
// that failed) will fail again with the same input, so they say to change
// the input instead. Everything else (connection, timeout, a server that is
// waking up) still says to retry.
export function databaseUnavailable(tool: string, tenant: TenantContext, error: unknown) {
  const described = describeDbError(error);
  logEvent(tenant, "database_call_failed", { tool, ...described });
  const code = described.code ?? "";
  const text =
    code.startsWith("23")
      ? "The database refused this change because it conflicts with data already there (for example a duplicate or a missing reference). Nothing was changed. Retrying the same call will fail the same way: check the values and change them."
      : code.startsWith("22")
        ? "The database refused one of the values (for example a number out of range or an impossible date). Nothing was changed. Retrying the same call will fail the same way: correct the value and call again."
        : "The database could not be reached just now. Nothing was changed. Try the same call again in a moment.";
  return { content: [{ type: "text" as const, text }], isError: true };
}

// The MCP version of HTTP 403: the caller is known, but not allowed. A tool
// error (not a protocol error) so the model can explain it to the user.
// Every refusal starts "Permission denied (403)" (the audit log reads it).
export function needsRole(needed: Exclude<Role, "member">, what: string, actual: Role = "member") {
  const who = needed === "owner" ? "the company's owner" : "company admins";
  return {
    content: [
      {
        type: "text" as const,
        text: `Permission denied (403): only ${who} can ${what}, and your role in this company is ${actual}. Ask ${needed === "owner" ? "the owner" : "an admin"} of your company.`,
      },
    ],
    isError: true,
  };
}

export const adminOnly = (what: string, actual: Role = "member") => needsRole("admin", what, actual);

// A table cell as the tools return it.
export const cell = z.union([z.string(), z.number(), z.null()]);
export const table = z.array(z.record(z.string(), cell));


// A calendar date. The regex keeps the shape; the refine rejects 2026-02-31.
export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD, such as 2026-03-01.")
  .refine((value) => !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value), "Not a real calendar date.");

// A short text version of a result table for the content block: the first
// rows as "key: value" lines. The full rows are in structuredContent.
export function preview(rows: object[], max = 12): string {
  const shown = rows.slice(0, max).map((row) => "- " + Object.entries(row).map(([k, v]) => `${k}: ${v}`).join(", "));
  return [...shown, ...(rows.length > max ? [`(and ${rows.length - max} more rows in the structured result)`] : [])].join("\n");
}
