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
import manifest from "../widgets/dist/manifest.json";
import orderFormHtml from "../widgets/dist/order-form.html?raw";
import ordersTableHtml from "../widgets/dist/orders-table.html?raw";
import salesChartHtml from "../widgets/dist/sales-chart.html?raw";

export type WidgetName = keyof typeof manifest;

const pages: Record<WidgetName, string> = {
  "order-form": orderFormHtml,
  "orders-table": ordersTableHtml,
  "sales-chart": salesChartHtml,
};

export type Widget = { name: WidgetName; uri: string; html: string };

export function widget(name: WidgetName): Widget {
  return { name, uri: `ui://stockroom/${name}-${manifest[name].version}.html`, html: pages[name] };
}

export const widgets: Widget[] = (Object.keys(pages) as WidgetName[]).map(widget);
