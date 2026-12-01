// The chat widgets Stockroom Inventory serves (MCP Apps).
//
// Each widget is a single self-contained HTML page built by
// `npm run build:widgets` (widgets/build.ts) into widgets/dist/. Vite's ?raw
// import puts the page into the Worker's own bundle as a string, so serving it
// is a plain return: no file system, no network, no other domain.
//
// The ui:// address carries the page's version, a hash of its contents.
// Hosts may keep a copy of a widget they have seen, so a changed page gets a
// new address instead of reusing the old one.
//
// Step 21: only plan-usage is left from the sales assistant. The stock table,
// reorder form, PO card and dashboard (SPEC.md section 6) arrive with their tools.
import manifest from "../../widgets/dist/manifest.json";
import planUsageHtml from "../../widgets/dist/plan-usage.html?raw";

export type WidgetName = keyof typeof manifest;

const pages: Record<WidgetName, string> = {
  "plan-usage": planUsageHtml,
};

// What each screen is, in the words a host (and a person reading
// resources/list) sees. The tool descriptions decide WHEN a screen appears.
const about: Record<WidgetName, { title: string; description: string }> = {
  "plan-usage": {
    title: "Plan",
    description: "The company's plan; admins get a button that opens the billing page in the browser. No payment happens in it. Shown by get_my_plan.",
  },
};

export type Widget = { name: WidgetName; uri: string; html: string; title: string; description: string };

export function widget(name: WidgetName): Widget {
  return { name, uri: `ui://stockroom/${name}-${manifest[name].version}.html`, html: pages[name], ...about[name] };
}

export const widgets: Widget[] = (Object.keys(pages) as WidgetName[]).map(widget);
