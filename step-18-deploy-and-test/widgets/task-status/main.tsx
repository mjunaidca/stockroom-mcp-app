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
import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { useStockroomWidget, type ToolResult } from "../shared/useStockroomWidget";
import { compact, pkr, textOf } from "../shared/format";

type Row = Record<string, string | number | null>;
type Stage = "collecting" | "awaiting_approval" | "published" | "refused" | "expired" | "failed" | "cancelled";
type Report = {
  run_id: string;
  stage: Stage;
  progress: string | null;
  period: { from: string; to: string };
  reason: string | null;
  summary: {
    totals: { orders: number; revenue: number; average_order_value: number };
    months: Row[];
    top_products: Row[];
    top_customers: Row[];
  } | null;
};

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

// The Workflow's steps in order, as the report row names them in `progress`.
const STEPS = [
  { key: "totals by month", label: "Totals by month" },
  { key: "top products", label: "Top products" },
  { key: "top customers", label: "Top customers" },
  { key: "draft", label: "Draft saved" },
  { key: "approval", label: "Approved" },
] as const;

// How many steps are done, from the stage and the step it is on.
function stepsDone(r: Report): number {
  if (r.stage === "published") return STEPS.length;
  if (r.stage === "awaiting_approval") return 4;
  const at = STEPS.findIndex((s) => s.key === r.progress);
  return at < 0 ? 0 : at; // the step named in progress is the one running now
}

const closed: Partial<Record<Stage, string>> = {
  refused: "Stopped",
  expired: "Expired",
  failed: "Did not finish",
  cancelled: "Cancelled",
};

function Steps({ report }: { report: Report }) {
  const done = stepsDone(report);
  const running = report.stage === "collecting";
  return (
    <ol className="flex flex-wrap gap-x-4 gap-y-1 text-xs" aria-label="Progress">
      {STEPS.map((s, i) => {
        const mark = i < done ? "✓" : i === done && running ? "→" : "○";
        return (
          <li key={s.key} className={i < done ? "" : "text-muted-foreground"} aria-current={i === done && running ? "step" : undefined}>
            <span aria-hidden="true">{mark} </span>
            {s.label}
          </li>
        );
      })}
    </ol>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border px-3 py-2">
      <div className="text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold tabular-nums">{value}</div>
    </div>
  );
}

function Top({ title, rows, name }: { title: string; rows: Row[]; name: (r: Row) => string }) {
  const max = Math.max(...rows.map((r) => Number(r.revenue ?? 0)), 1);
  return (
    <div className="rounded-md border p-3">
      <div className="mb-2 text-muted-foreground">{title}</div>
      <ol className="space-y-1.5">
        {rows.slice(0, 5).map((r) => (
          <li key={name(r)}>
            <div className="flex justify-between gap-2 text-xs">
              <span className="truncate">{name(r)}</span>
              <span className="tabular-nums text-muted-foreground">{compact.format(Number(r.revenue ?? 0))}</span>
            </div>
            <div className="h-2 rounded-sm bg-muted" aria-hidden="true">
              <div className="h-2 rounded-sm bg-primary" style={{ width: `${(Number(r.revenue ?? 0) / max) * 100}%` }} />
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function Summary({ report }: { report: Report }) {
  const s = report.summary!;
  const months = s.months.map((m) => ({ month: String(m.month), revenue: Number(m.revenue ?? 0) }));
  const max = Math.max(...months.map((m) => m.revenue), 1);
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-2">
        <Tile label="Orders" value={pkr.format(s.totals.orders)} />
        <Tile label="Revenue (PKR)" value={compact.format(s.totals.revenue)} />
        <Tile label="Average order (PKR)" value={compact.format(s.totals.average_order_value)} />
      </div>
      <figure className="m-0 rounded-md border p-3">
        <figcaption className="mb-2 text-muted-foreground">Revenue by month</figcaption>
        <div className="flex h-32 items-end gap-1" aria-hidden="true">
          {months.map((m) => (
            <div key={m.month} className="flex-1 rounded-t-sm bg-primary" style={{ height: `${(m.revenue / max) * 100}%` }} title={`${m.month}: ${pkr.format(m.revenue)} PKR`} />
          ))}
        </div>
        <table className="sr-only">
          <caption>Revenue by month</caption>
          <tbody>
            {months.map((m) => (
              <tr key={m.month}>
                <td>{m.month}</td>
                <td>{pkr.format(m.revenue)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </figure>
      <div className="grid gap-2 sm:grid-cols-2">
        <Top title="Top products" rows={s.top_products} name={(r) => String(r.name)} />
        <Top title="Top customers" rows={s.top_customers} name={(r) => `${r.customer}${r.city ? `, ${r.city}` : ""}`} />
      </div>
    </div>
  );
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

  const status =
    report.stage === "collecting"
      ? stopped
        ? "Still being built. Ask for its status to see more."
        : "Being built…"
      : report.stage === "awaiting_approval"
        ? "Draft ready: waiting for a company admin to approve it."
        : report.stage === "published"
          ? "Approved and published."
          : closed[report.stage];

  return (
    <div className="space-y-3 p-2">
      <div>
        <div className="font-semibold">
          Sales report · {report.period.from} to {report.period.to}
        </div>
        <div className="text-muted-foreground" role="status" aria-live="polite">
          {status}
        </div>
      </div>
      {report.stage in closed ? (
        <p className="text-danger" role="alert">
          {report.reason ?? "Nothing was published."}
        </p>
      ) : (
        <Steps report={report} />
      )}
      {report.summary && (report.stage === "awaiting_approval" || report.stage === "published") && <Summary report={report} />}
      {problem && <p className="text-xs text-danger">{problem}</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TaskStatus />
  </StrictMode>,
);
