// Stockroom Inventory's tools: the ONE list of what this product offers.
// src/index.ts (the composition root) calls registerInventoryTools once per
// request, after the platform guards are installed, and passes ADMIN_TOOLS
// to the platform's scope and audit guards.
//
// One feature folder per area (stock/, suppliers/, purchasing/, dashboard/,
// imports/), each with its rules, queries and tools; plus the platform tools
// the product chooses to offer (SPEC.md section 5, "Platform").
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer, RequestStateCodec } from "@modelcontextprotocol/server";
import type { Sealed } from "../platform/confirm";
import type { TenantContext } from "../platform/tenant";
import { registerBillingTools } from "./tools/billing";
import { registerCompanyTools } from "./tools/company";
import { registerStockTools } from "./stock/tools";
import { registerSupplierTools } from "./suppliers/tools";
import { registerPurchasingTools } from "./purchasing/tools";
import { registerDashboardTools } from "./dashboard/tools";
import { registerImportTools } from "./imports/tools";
import { widgets } from "./widgets";

// Tools that act for the whole company: they need the stockroom:admin scope
// (src/platform/scopes.ts) and are audited even when they only read
// (src/platform/audit.ts). Their own code checks the role as well.
export const ADMIN_TOOLS: ReadonlySet<string> = new Set([
  "save_product",
  "save_supplier",
  "approve_purchase_order",
  "cancel_purchase_order",
  "import_inventory_file",
  "check_import",
  "list_company_members",
  "invite_member",
  "remove_member",
  "update_company_settings",
]);

export function registerInventoryTools(server: McpServer, tenant: TenantContext, confirmations: RequestStateCodec<Sealed>): void {
  // The chat widgets (MCP Apps). Each one is a ui:// resource the host reads
  // and draws in a sandboxed frame; a tool names the widget it wants in
  // _meta.ui.resourceUri. The page holds no data: that arrives from the
  // tool's result, which ran under this caller's company.
  for (const w of widgets) {
    registerAppResource(server, w.title, w.uri, { description: w.description }, async () => ({
      contents: [{ uri: w.uri, mimeType: RESOURCE_MIME_TYPE, text: w.html }],
    }));
  }

  registerStockTools(server, tenant, confirmations);
  registerSupplierTools(server, tenant);
  registerPurchasingTools(server, tenant, confirmations);
  registerDashboardTools(server, tenant);
  registerImportTools(server, tenant);
  registerCompanyTools(server, tenant, confirmations);
  registerBillingTools(server, tenant);
}
