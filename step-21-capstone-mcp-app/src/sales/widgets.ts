// The chat widgets the Worker can serve (MCP Apps, Step 09).
//
// Each widget is a single self-contained HTML page built by
// `npm run build:widgets` (widgets/build.ts) into widgets/dist/. Vite's ?raw
// import puts the page into the Worker's own bundle as a string, so serving it
// is a plain return: no file system, no network, no other domain.
//
// The ui:// address carries the page's version, a hash of its contents
// (pick 7A). Hosts may keep a copy of a widget they have seen, so a changed
// page gets a new address instead of reusing the old one.
import manifest from "../../widgets/dist/manifest.json";
import dashboardHtml from "../../widgets/dist/dashboard.html?raw";
import orderFormHtml from "../../widgets/dist/order-form.html?raw";
import ordersTableHtml from "../../widgets/dist/orders-table.html?raw";
import salesChartHtml from "../../widgets/dist/sales-chart.html?raw";
import taskStatusHtml from "../../widgets/dist/task-status.html?raw";
import planUsageHtml from "../../widgets/dist/plan-usage.html?raw";

export type WidgetName = keyof typeof manifest;

const pages: Record<WidgetName, string> = {
  dashboard: dashboardHtml,
  "order-form": orderFormHtml,
  "orders-table": ordersTableHtml,
  "sales-chart": salesChartHtml,
  "task-status": taskStatusHtml,
  "plan-usage": planUsageHtml,
};

// What each screen is, in the words a host (and a person reading
// resources/list) sees. The tool descriptions decide WHEN a screen appears;
// these only say what it is.
const about: Record<WidgetName, { title: string; description: string }> = {
  dashboard: {
    title: "Sales dashboard",
    description:
      "A screen the model composes from approved parts (KPI cards, charts, tables, the sales report), each filled with the company's own data by the server. Charts can drill down into the orders behind a bar. Shown by show_sales_dashboard.",
  },
  "orders-table": {
    title: "Orders table",
    description: "A sortable table of the company's sales orders, one page at a time, with Load more. Shown by list_orders.",
  },
  "sales-chart": {
    title: "Sales chart",
    description: "Sales totals (orders, revenue, average order) and a chart of revenue by month, product or customer. Shown by get_sales_summary.",
  },
  "task-status": {
    title: "Sales report status",
    description: "A year-end sales report as it is built (step by step), then its totals, revenue by month and top products and customers. Shown by start_sales_report and get_report_status.",
  },
  "plan-usage": {
    title: "Plan and usage",
    description: "The company's plan, units and year-end reports used this month, and when the allowance starts again; admins get a button that opens the billing page in the browser. No payment happens in it. Shown by get_my_plan.",
  },
  "order-form": {
    title: "Order form",
    description: "An order form with the company's customers and products, pre-filled with what is already known; Record saves it with create_order. Shown by prepare_order.",
  },
};

export type Widget = { name: WidgetName; uri: string; html: string; title: string; description: string };

export function widget(name: WidgetName): Widget {
  return { name, uri: `ui://stockroom/${name}-${manifest[name].version}.html`, html: pages[name], ...about[name] };
}

export const widgets: Widget[] = (Object.keys(pages) as WidgetName[]).map(widget);
