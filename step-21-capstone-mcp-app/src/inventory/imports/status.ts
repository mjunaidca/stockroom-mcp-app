// Step 21: where an import stands, read from the imports table and its row
// outcomes. One answer for check_import (the tool every client can call) and
// for tasks/get (MCP Tasks, for clients that follow long-running work).
import { forTenant } from "../../platform/db";
import type { TenantContext } from "../../platform/tenant";
import { fence } from "../../platform/untrusted";

export type ImportState = "in_progress" | "finished" | "stopped" | "stalled";

export interface ImportStatus {
  importId: number;
  kind: string;
  state: ImportState;
  rows: number;
  counts: { imported: number; already_imported: number; failed: number; refused: number; waiting: number };
  problems: { row: number; outcome: string; reason: string | null }[];
  stoppedReason: string | null;
  startedAt: string;
  updatedAt: string;
  text: string;
}

export async function importStatus(tenant: TenantContext, importId: number): Promise<ImportStatus | null> {
  const out = await forTenant(tenant, "read", async (tx) => {
    const [run] = await tx.query<{ kind: string; row_count: number; finished: boolean; stopped_reason: string | null; idle_minutes: number; started_at: string; updated_at: string }>(
      `SELECT kind, row_count, finished_at IS NOT NULL AS finished, stopped_reason, extract(epoch FROM now() - coalesce((SELECT max(recorded_at) FROM import_rows r WHERE r.org_id = i.org_id AND r.import_id = i.import_id), started_at))::int / 60 AS idle_minutes,
              to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_at,
              to_char(coalesce(finished_at, (SELECT max(recorded_at) FROM import_rows r WHERE r.org_id = i.org_id AND r.import_id = i.import_id), started_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at
         FROM imports i WHERE org_id = $1 AND import_id = $2`,
      [tx.orgId, importId],
    );
    if (!run) return null;
    const counts = await tx.query<{ outcome: string; n: number }>("SELECT outcome, count(*)::int AS n FROM import_rows WHERE org_id = $1 AND import_id = $2 GROUP BY outcome", [tx.orgId, importId]);
    const problems = await tx.query<{ row: number; outcome: string; reason: string | null }>(
      `SELECT row_number AS row, outcome, reason FROM import_rows WHERE org_id = $1 AND import_id = $2 AND outcome IN ('failed', 'refused') ORDER BY row_number LIMIT 20`,
      [tx.orgId, importId],
    );
    return { run, counts, problems };
  });
  if (!out) return null;
  const by = Object.fromEntries(out.counts.map((c) => [c.outcome, c.n])) as Record<string, number>;
  const done = (by.imported ?? 0) + (by.already_imported ?? 0) + (by.failed ?? 0) + (by.refused ?? 0);
  const counts = { imported: by.imported ?? 0, already_imported: by.already_imported ?? 0, failed: by.failed ?? 0, refused: by.refused ?? 0, waiting: Math.max(0, out.run.row_count - done) };
  // Not finished and nothing written for 15 minutes, counted from the LAST
  // row recorded (Codex round 2: counting from the start missed an import
  // whose later batches vanished after the first succeeded). A batch's
  // retries take under 8 minutes, so 15 idle minutes means it is stuck.
  const state: ImportState = out.run.stopped_reason ? "stopped" : out.run.finished ? "finished" : out.run.idle_minutes >= 15 ? "stalled" : "in_progress";
  const text =
    `Import ${importId} (${out.run.kind}): ${state.replace("_", " ")}. ${counts.imported} imported, ${counts.already_imported} already imported before, ${counts.failed} failed, ${counts.refused} refused, ${counts.waiting} waiting.` +
    (out.run.stopped_reason ? ` Stopped because: ${out.run.stopped_reason}` : "") +
    (state === "stalled" ? " Nothing has been written for 15 minutes: run the same file again (rows already imported are skipped)." : "") +
    // The reasons can quote the file (a SKU, a rejected cell), so they are
    // fenced as data (Codex review), never plain model-visible text.
    (out.problems.length ? `\n${fence("Rows that failed or were refused (reasons may quote the uploaded file)", out.problems.map((p) => ({ label: `row ${p.row} ${p.outcome}`, value: p.reason ?? "" })))}` : "");
  return {
    importId,
    kind: out.run.kind,
    state,
    rows: out.run.row_count,
    counts,
    problems: out.problems,
    stoppedReason: out.run.stopped_reason,
    startedAt: out.run.started_at,
    updatedAt: out.run.updated_at,
    text,
  };
}

// The tool result check_import returns (and a finished task carries).
export const statusResult = (s: ImportStatus) => ({
  content: [{ type: "text" as const, text: s.text }],
  structuredContent: { import_id: s.importId, kind: s.kind, state: s.state, rows: s.rows, counts: s.counts, problems: s.problems, stopped_reason: s.stoppedReason },
});
