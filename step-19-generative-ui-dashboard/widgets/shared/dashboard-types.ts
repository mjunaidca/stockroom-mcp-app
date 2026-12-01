// The contract between show_sales_dashboard (the server) and the dashboard widget
// (Step 19). The server builds these panels from its own SQL; the widget only
// draws them. Shared as types only, so the Worker and the browser agree on
// the shape without sharing any code.
//
// Approved parts (book lesson 20.10): the model picks a PART and a SOURCE by
// name; every value below is filled in by the server for the caller's company.

// The catalog. "form" is in the library too (prepare_order's order form), but
// a dashboard never shows one: show_sales_dashboard only reads.
export const DASHBOARD_PARTS = ["kpi", "chart", "table", "report"] as const;
export type DashboardPart = (typeof DASHBOARD_PARTS)[number];

// How a value is written: money, a plain count, or a date.
export type ValueKind = "pkr" | "count" | "text" | "date";

export type KpiItem = {
  label: string;
  value: number;
  kind: "pkr" | "count";
  // The same figure for the comparison period, when there is one.
  previous?: number | null;
  // A short line under the figure ("3 months, PKR"), never a number of its own.
  hint?: string;
};

export type ChartBar = {
  key: string; // what a drill-down sends back (a month "2026-10", a customer email, a SKU)
  label: string;
  value: number;
  projected?: boolean; // drawn dashed: a projection, not recorded sales
};

// What clicking a bar opens: the same panel request, made by the widget
// through the app-only get_dashboard_panel tool (pick B2).
export type Drill = { source: "orders"; by: "month" | "customer" | "product" };

// The arguments the widget sends to get_dashboard_panel when a bar is clicked:
// "the orders behind this bar". The server reads the period and the filter,
// checks them like any tool input, and answers for the caller's company only.
export type DrillRequest = {
  from?: string;
  to?: string;
  panel: { part: "table"; source: "orders"; month?: string; customer?: string; product?: string };
};

export type Column = { key: string; label: string; kind: ValueKind };
export type Row = Record<string, string | number | null>;

export type ReportPanel = {
  run_id: string;
  stage: "collecting" | "awaiting_approval" | "published" | "refused" | "expired" | "failed" | "cancelled";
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

type Base = { id: string; title: string; source: string; note?: string };

export type Panel =
  | (Base & { part: "kpi"; items: KpiItem[] })
  | (Base & { part: "chart"; layout: "columns" | "ranked"; bars: ChartBar[]; drill?: Drill })
  | (Base & { part: "table"; columns: Column[]; rows: Row[]; total?: number })
  | (Base & { part: "report"; report: ReportPanel | null })
  // A panel whose data could not be loaded. The rest of the screen still shows.
  | (Base & { part: "error"; message: string });

export type Dashboard = {
  title: string;
  period: { from: string; to: string } | null;
  compare: { from: string; to: string } | null;
  panels: Panel[];
};
