// TaskStatus: the year-end sales report as it moves, then the report itself
// (Step 14, prompt 5). Shown by start_sales_report and get_report_status.
//
// A widget can only call TOOLS through the host, not tasks/get, so it follows
// the report through get_report_status, the step 13 fallback tool. That is
// also why it works in ChatGPT and Claude Desktop, which have no Tasks. On
// Claude web the finished task's result is start_sales_report's result with
// the whole report in it, so the same widget shows the report straight away.
//
// Live while it matters (Muhammad's picks, DISCUSSION.md): it asks again every
// 5 s only while the report is being built, and stops when it waits for
// approval, is finished, or after 10 minutes. No Approve button: publishing
// stays a deliberate step (the task's form, or approve_report after the model
// shows the totals).
//
// Step 19: the drawing moved to the shared report part (parts/ReportView),
// which the dashboard uses too; this file only follows the run.
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { useStockroomWidget, type ToolResult } from "../shared/useStockroomWidget";
import { textOf } from "../shared/format";
import type { ReportPanel } from "../shared/dashboard-types";
import { ReportView } from "../shared/parts/ReportView";

type Report = ReportPanel;

const POLL_MS = 5_000;
const POLL_FOR_MS = 10 * 60_000;

// get_report_status returns the report itself; start_sales_report returns
// { run_id, period, already_running } and, as a finished task, `report`.
function readResult(result: ToolResult): { runId: string | null; report: Report | null } {
  const data = result.structuredContent as (Partial<Report> & { report?: Report }) | undefined;
  if (!data || result.isError) return { runId: null, report: null };
  if (data.report) return { runId: data.report.run_id, report: data.report };
  if (data.stage) return { runId: data.run_id ?? null, report: data as Report };
  return { runId: data.run_id ?? null, report: null };
}

function TaskStatus() {
  const { app, isConnected, error, result } = useStockroomWidget("task-status");
  const [report, setReport] = useState<Report | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [stopped, setStopped] = useState(false);
  const startedAt = useRef(Date.now());

  // What the tool that opened this widget returned.
  useEffect(() => {
    if (!result) return;
    const read = readResult(result);
    if (!read.runId) return setProblem(textOf(result));
    setRunId(read.runId);
    if (read.report) setReport(read.report);
  }, [result]);

  // Ask again while it matters: no report yet, or still being built.
  useEffect(() => {
    if (!app || !runId || stopped) return;
    if (report && report.stage !== "collecting") return;
    if (Date.now() - startedAt.current > POLL_FOR_MS) return setStopped(true);
    const timer = setTimeout(
      async () => {
        try {
          const next = (await app.callServerTool({ name: "get_report_status", arguments: { run_id: runId } })) as ToolResult;
          const read = readResult(next);
          if (read.report) setReport(read.report);
          else setProblem(textOf(next));
        } catch (e) {
          setProblem(`Could not check the report: ${e instanceof Error ? e.message : String(e)}`);
          setStopped(true);
        }
      },
      report ? POLL_MS : 0, // the first look is immediate
    );
    return () => clearTimeout(timer);
  }, [app, runId, report, stopped]);

  if (error) return <p className="p-3 text-danger">Could not connect to the chat: {error.message}</p>;
  if (problem && !report) return <p className="p-3 text-danger" role="alert">{problem}</p>;
  if (!isConnected || !report) return <p className="p-3 text-muted-foreground">Loading the report…</p>;

  return (
    <div className="space-y-3 p-2">
      <ReportView report={report} stopped={stopped} />
      {problem && <p className="text-xs text-danger">{problem}</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TaskStatus />
  </StrictMode>,
);
