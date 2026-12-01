// Part: report. The year-end sales report (Steps 13 and 14): where the
// Workflow is, then, once the draft exists, its totals, revenue by month and
// the top products and customers, drawn with the other parts.
// No Approve button: publishing stays a deliberate step (approve_report).
import type { ReportPanel, Row } from "../dashboard-types";
import { BarChart } from "./BarChart";
import { Kpi } from "./Kpi";

// The Workflow's steps in order, as the report row names them in `progress`.
const STEPS = [
  { key: "totals by month", label: "Totals by month" },
  { key: "top products", label: "Top products" },
  { key: "top customers", label: "Top customers" },
  { key: "draft", label: "Draft saved" },
  { key: "approval", label: "Approved" },
] as const;

const closed: Partial<Record<ReportPanel["stage"], string>> = {
  refused: "Stopped",
  expired: "Expired",
  failed: "Did not finish",
  cancelled: "Cancelled",
};

function stepsDone(r: ReportPanel): number {
  if (r.stage === "published") return STEPS.length;
  if (r.stage === "awaiting_approval") return 4;
  const at = STEPS.findIndex((s) => s.key === r.progress);
  return at < 0 ? 0 : at; // the step named in progress is the one running now
}

export function reportStatus(r: ReportPanel, stopped = false): string {
  if (r.stage === "collecting") return stopped ? "Still being built. Ask for its status to see more." : "Being built…";
  if (r.stage === "awaiting_approval") return "Draft ready: waiting for a company admin to approve it.";
  if (r.stage === "published") return "Approved and published.";
  return closed[r.stage] ?? r.stage;
}

function Steps({ report }: { report: ReportPanel }) {
  const done = stepsDone(report);
  const running = report.stage === "collecting";
  return (
    <ol className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs" aria-label="Progress">
      {STEPS.map((s, i) => (
        <li key={s.key} className={i < done ? "" : "text-muted-foreground"} aria-current={i === done && running ? "step" : undefined}>
          <span aria-hidden="true">{i < done ? "✓" : i === done && running ? "→" : "○"} </span>
          {s.label}
        </li>
      ))}
    </ol>
  );
}

const bar = (key: string, label: string, r: Row) => ({ key, label, value: Number(r.revenue ?? 0) });

export function ReportView({ report, stopped = false }: { report: ReportPanel; stopped?: boolean }) {
  const s = report.summary;
  const showSummary = s && (report.stage === "awaiting_approval" || report.stage === "published");
  return (
    <div className="space-y-3">
      <div>
        <div className="font-semibold">
          Sales report · {report.period.from} to {report.period.to}
        </div>
        <div className="text-muted-foreground" role="status" aria-live="polite">
          {reportStatus(report, stopped)}
        </div>
      </div>
      {report.stage in closed ? (
        <p className="m-0 text-danger" role="alert">
          {report.reason ?? "Nothing was published."}
        </p>
      ) : (
        <Steps report={report} />
      )}
      {showSummary && (
        <>
          <Kpi
            items={[
              { label: "Orders", value: s.totals.orders, kind: "count" },
              { label: "Revenue (PKR)", value: s.totals.revenue, kind: "pkr" },
              { label: "Average order (PKR)", value: s.totals.average_order_value, kind: "pkr" },
            ]}
          />
          <div className="rounded-md border p-3">
            <BarChart caption="Revenue by month" layout="columns" bars={s.months.map((m) => bar(String(m.month), String(m.month), m))} />
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded-md border p-3">
              <BarChart caption="Top products" layout="ranked" bars={s.top_products.slice(0, 5).map((r) => bar(String(r.sku ?? r.name), String(r.name), r))} />
            </div>
            <div className="rounded-md border p-3">
              <BarChart
                caption="Top customers"
                layout="ranked"
                bars={s.top_customers.slice(0, 5).map((r) => bar(String(r.email ?? r.customer), `${r.customer}${r.city ? `, ${r.city}` : ""}`, r))}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
