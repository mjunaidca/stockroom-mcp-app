// Step 16, prompt 6: the audit log (risk R6): who did what, when, with what
// result, kept in Neon (db/migrations/0016_audit_log.sql), per company under
// row-level security, append-only for the Worker.
//
// Installed once in createServer, BEFORE the write limit and the scopes
// (they wrap what we wrap, so our wrapper sees their answers too: a call the
// write limit refused is recorded as rate_limited). Like the write limit,
// it covers every tool in one place, so a new tool can't be added unaudited.
//
// What is recorded: tools that change something, and admin tools (even
// read-only ones: "who looked at the member list?" is a fair question).
// Plain reads by members are not: they change nothing and would bury the
// rows that matter.
//
// What is never recorded: argument values, tool output, tokens. Only the
// argument NAMES ("email", "confirmation_code"), so the log can't leak a
// secret or a customer's details.
import type { McpServer } from "@modelcontextprotocol/server";
import { forTenant } from "./db";
import type { AdminTools } from "./scopes";
import { logEvent, type TenantContext } from "./tenant";

export type Outcome = "ok" | "error" | "forbidden" | "rate_limited" | "confirmation_asked" | "confirmation_refused";

type Result = { isError?: boolean; resultType?: string; content?: { type: string; text?: string }[] };

// The outcome, read from the answer every tool already gives. The phrases
// are the ones our own helpers write (adminOnly, rateLimited, confirmFirst);
// test/audit.test.ts pins each one, so changing a phrase fails a test
// instead of silently mislabelling the log.
export function outcomeOf(result: Result): Outcome {
  if (result.resultType === "input_required") return "confirmation_asked";
  if (!result.isError) return "ok";
  const text = result.content?.[0]?.text ?? "";
  if (text.startsWith("Permission denied (403)")) return "forbidden";
  if (text.startsWith("Rate limit reached (429)")) return "rate_limited";
  if (text.startsWith("Not done yet: this needs the user's confirmation")) return "confirmation_asked";
  if (/did not confirm|did not match|confirmation code is invalid|confirmation was for a different|confirmation code was for a different/.test(text)) return "confirmation_refused";
  return "error";
}

export interface AuditEntry {
  tool: string;
  outcome: Outcome;
  argNames: string[];
}

// One row. Best effort on purpose: the action has already happened (or been
// refused) by the time we write, so a failed audit write must not turn a
// done action into an error the model would retry. It is logged loudly
// instead (audit_write_failed), for the operator to see.
export async function recordAudit(tenant: TenantContext, clientId: string, entry: AuditEntry): Promise<void> {
  try {
    await forTenant(tenant, "write", (db) =>
      db.query(
        `INSERT INTO audit_log (org_id, user_id, client_id, tool, outcome, arg_names, request_id)
         VALUES ($1, $2, $3, $4, $5, $6::text[], $7)`,
        [db.orgId, tenant.userId, clientId.slice(0, 300), entry.tool, entry.outcome, entry.argNames.slice(0, 20), tenant.requestId],
      ),
    );
  } catch (error) {
    logEvent(tenant, "audit_write_failed", { tool: entry.tool, outcome: entry.outcome, kind: error instanceof Error ? error.name : "unknown" });
  }
}

export function auditTools(server: McpServer, tenant: TenantContext, clientId: string, adminTools: AdminTools): void {
  const register = server.registerTool.bind(server);
  const wrapped = (name: string, config: { annotations?: { readOnlyHint?: boolean } }, handler: (...args: never[]) => unknown) => {
    const audited = config.annotations?.readOnlyHint !== true || adminTools.has(name);
    if (!audited) return register(name, config as never, handler as never);
    const recording = async (...args: never[]) => {
      const result = (await handler(...args)) as Result;
      const input = args[0] as unknown;
      const argNames = input && typeof input === "object" ? Object.keys(input).sort() : [];
      await recordAudit(tenant, clientId, { tool: name, outcome: outcomeOf(result), argNames });
      return result;
    };
    return register(name, config as never, recording as never);
  };
  server.registerTool = wrapped as typeof server.registerTool;
}

export interface AuditRow {
  at: string;
  user_id: string;
  client_id: string | null;
  tool: string;
  outcome: Outcome;
  arg_names: string[];
  request_id: string;
}

export const AUDIT_PAGE_MAX = 50;

// Newest first, this company only (row-level security AND the $1 filter).
export function listAudit(tenant: TenantContext, input: { limit: number; tool?: string; outcome?: Outcome }): Promise<AuditRow[]> {
  return forTenant(tenant, "read", (db) =>
    db.query<AuditRow>(
      `SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at, user_id, client_id, tool, outcome, arg_names, request_id
         FROM audit_log
        WHERE org_id = $1 AND ($2::text IS NULL OR tool = $2) AND ($3::text IS NULL OR outcome = $3)
        ORDER BY at DESC, id DESC
        LIMIT $4`,
      [db.orgId, input.tool ?? null, input.outcome ?? null, Math.min(input.limit, AUDIT_PAGE_MAX)],
    ),
  );
}
