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
// Step 21: the screens of SPEC.md section 6, plus plan-usage from step 20.
import manifest from "../../widgets/dist/manifest.json";
import dashboardHtml from "../../widgets/dist/dashboard.html?raw";
import planUsageHtml from "../../widgets/dist/plan-usage.html?raw";
import poCardHtml from "../../widgets/dist/po-card.html?raw";
import reorderFormHtml from "../../widgets/dist/reorder-form.html?raw";
import stockTableHtml from "../../widgets/dist/stock-table.html?raw";

export type WidgetName = keyof typeof manifest;

const pages: Record<WidgetName, string> = {
  "stock-table": stockTableHtml,
  "reorder-form": reorderFormHtml,
  "po-card": poCardHtml,
  dashboard: dashboardHtml,
  "plan-usage": planUsageHtml,
};

// What each screen is, in the words a host (and a person reading
// resources/list) sees. The tool descriptions decide WHEN a screen appears.
const about: Record<WidgetName, { title: string; description: string }> = {
  "stock-table": {
    title: "Stock table",
    description: "Products with on hand, on order, the next delivery date and a low flag; each row can be added to the supplier's draft PO. Shown by check_stock.",
  },
  "reorder-form": {
    title: "Reorder review",
    description: "What to order, grouped by supplier, each line with its reason and an editable quantity; Create draft makes the supplier's draft PO. Shown by review_reorders.",
  },
  "po-card": {
    title: "Purchase order",
    description: "One purchase order: its lines, status and due date, with the actions the person may take now (submit, approve or reject, mark sent, print). Shown by the purchase-order tools.",
  },
  dashboard: {
    title: "Inventory dashboard",
    description: "Stock value, low stock, late purchase orders, slow stock and value by supplier, as the model chose. Shown by show_inventory_dashboard.",
  },
  "plan-usage": {
    title: "Plan",
    description: "The company's plan and how much of its limits (people, stocked products, imports this month) is used; the owner gets a button that opens the billing page in the browser. No payment happens in it. Shown by get_my_plan.",
  },
};

export type Widget = { name: WidgetName; uri: string; html: string; title: string; description: string };

export function widget(name: WidgetName): Widget {
  return { name, uri: `ui://stockroom/${name}-${manifest[name].version}.html`, html: pages[name], ...about[name] };
}

export const widgets: Widget[] = (Object.keys(pages) as WidgetName[]).map(widget);
