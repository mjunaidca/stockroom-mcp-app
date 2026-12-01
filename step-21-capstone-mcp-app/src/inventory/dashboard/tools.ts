// Step 21: show_inventory_dashboard (SPEC.md 5, 6). The model chooses which
// parts to show from what the person asked; the server fills each part with
// this company's numbers, computed by the same rules the other tools use
// (needsReorder, isLate, stockValue), so the dashboard never disagrees with
// check_stock or track_purchase_orders.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../../platform/db";
import { databaseUnavailable, readOnly } from "../../platform/server";
import { readSettings } from "../../platform/settings";
import type { TenantContext } from "../../platform/tenant";
import { quoteValue } from "../../platform/untrusted";
import { today } from "../purchasing/queries";
import { isLate, type PoStatus } from "../purchasing/rules";
import { stockFacts } from "../stock/queries";
import { available, needsReorder, stockValue } from "../stock/rules";
import { widget } from "../widgets";

export const PARTS = ["kpis", "low_stock", "late_orders", "slow_stock", "value_by_supplier"] as const;
const ROWS = 20;

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export function registerDashboardTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "show_inventory_dashboard",
    {
      title: "Show the inventory dashboard",
      description:
        "Dashboard, overview, how is the stockroom doing, stock value, what's late, what's not selling: shows the parts asked for: " +
        "kpis (stock value, products low, open, late and waiting POs, shelves to count), low_stock, late_orders, slow_stock (stock that hasn't sold in the period) and value_by_supplier. " +
        "Pick only the parts the user asked about; default kpis, low_stock and late_orders. Stock value is on hand x the preferred supplier's current cost.",
      inputSchema: z.object({
        parts: z.array(z.enum(PARTS)).min(1).max(5).default(["kpis", "low_stock", "late_orders"]),
        period_days: z.union([z.literal(30), z.literal(60), z.literal(90)]).default(90).describe("For slow_stock: no sales in this many days. 90 at most (the sales history kept for reorders)."),
      }),
      outputSchema: z.object({
        currency: z.string(),
        kpis: z.object({ stock_value: z.number(), products_low: z.number(), open_pos: z.number(), late_pos: z.number(), awaiting_approval: z.number(), count_needed: z.number() }).optional(),
        low_stock: z.array(z.object({ sku: z.string(), name: z.string(), available: z.number(), reorder_point: z.number(), supplier: z.string().nullable() })).optional(),
        late_orders: z.array(z.object({ po_number: z.string(), supplier: z.string(), expected_on: z.string(), days_late: z.number(), total: z.number() })).optional(),
        slow_stock: z.array(z.object({ sku: z.string(), name: z.string(), on_hand: z.number(), value: z.number(), sold90: z.number() })).optional(),
        value_by_supplier: z.array(z.object({ supplier: z.string(), value: z.number() })).optional(),
      }),
      annotations: readOnly,
      _meta: { ui: { resourceUri: widget("dashboard").uri } },
    },
    async ({ parts, period_days }) => {
      try {
        const data = await forTenant(tenant, "read", async (tx) => {
          const settings = await readSettings(tx);
          const stock = await stockFacts(tx);
          const pos = await tx.query<{ po_number: string; supplier: string; status: PoStatus; expected_on: string | null; total: number }>(
            `SELECT o.po_number, s.name AS supplier, o.status, to_char(o.expected_on, 'YYYY-MM-DD') AS expected_on,
                    coalesce(sum(l.qty_ordered * l.unit_cost), 0)::float8 AS total
               FROM purchase_orders o
               JOIN suppliers s ON s.org_id = o.org_id AND s.supplier_id = o.supplier_id
               LEFT JOIN purchase_order_lines l ON l.org_id = o.org_id AND l.po_id = o.po_id
              WHERE o.org_id = $1 AND o.status IN ('draft', 'submitted', 'approved', 'sent', 'partly_received')
              GROUP BY o.org_id, o.po_id, s.name ORDER BY o.po_id`,
            [tx.orgId],
          );
          // Sold in the chosen period (the 90-day figure in stockFacts is for reorders).
          const recent = new Map(
            (
              await tx.query<{ product_id: number; sold: number }>(
                `SELECT product_id, (-sum(qty))::int AS sold FROM stock_movements
                  WHERE org_id = $1 AND kind = 'sold' AND created_at >= now() - make_interval(days => $2) GROUP BY product_id`,
                [tx.orgId, period_days],
              )
            ).map((r) => [r.product_id, r.sold]),
          );
          return { settings, stock, pos, recent };
        });
        const on = today();
        const low = data.stock.filter(needsReorder);
        const late = data.pos.filter((p) => isLate({ status: p.status, expectedOn: p.expected_on }, on));
        const valueOf = (s: (typeof data.stock)[number]) => stockValue(s.onHand, s.unitCost);
        const out: Record<string, unknown> = { currency: data.settings.currency };
        if (parts.includes("kpis")) {
          out.kpis = {
            stock_value: Math.round(data.stock.reduce((sum, s) => sum + valueOf(s), 0) * 100) / 100,
            products_low: low.length,
            open_pos: data.pos.length,
            late_pos: late.length,
            awaiting_approval: data.pos.filter((p) => p.status === "submitted").length,
            count_needed: data.stock.filter((s) => s.countNeeded).length,
          };
        }
        if (parts.includes("low_stock")) {
          out.low_stock = low
            .sort((a, b) => available(a) - a.reorderPoint - (available(b) - b.reorderPoint))
            .slice(0, ROWS)
            .map((s) => ({ sku: s.sku, name: s.name, available: available(s), reorder_point: s.reorderPoint, supplier: s.supplier?.name ?? null }));
        }
        if (parts.includes("late_orders")) {
          out.late_orders = late
            .map((p) => ({ po_number: p.po_number, supplier: p.supplier, expected_on: p.expected_on!, days_late: daysBetween(p.expected_on!, on), total: Math.round(p.total * 100) / 100 }))
            .sort((a, b) => b.days_late - a.days_late)
            .slice(0, ROWS);
        }
        if (parts.includes("slow_stock")) {
          out.slow_stock = data.stock
            .filter((s) => s.stocked && s.onHand > 0 && !data.recent.get(s.productId))
            .map((s) => ({ sku: s.sku, name: s.name, on_hand: s.onHand, value: valueOf(s), sold90: s.sold90 ?? 0 }))
            .sort((a, b) => b.value - a.value)
            .slice(0, ROWS);
        }
        if (parts.includes("value_by_supplier")) {
          const by = new Map<string, number>();
          for (const s of data.stock) {
            const key = s.supplier?.name ?? "(no supplier set)";
            by.set(key, (by.get(key) ?? 0) + valueOf(s));
          }
          out.value_by_supplier = [...by.entries()].map(([supplier, value]) => ({ supplier, value: Math.round(value * 100) / 100 })).sort((a, b) => b.value - a.value);
        }
        const lines: string[] = [];
        const k = out.kpis as { stock_value: number; products_low: number; open_pos: number; late_pos: number; awaiting_approval: number; count_needed: number } | undefined;
        if (k) lines.push(`Stock value ${k.stock_value.toFixed(2)} ${data.settings.currency}; ${k.products_low} products low; ${k.open_pos} open POs (${k.late_pos} late, ${k.awaiting_approval} waiting for approval); ${k.count_needed} shelves to count.`);
        if (out.low_stock) lines.push(`Low: ${(out.low_stock as { sku: string }[]).map((s) => s.sku).join(", ") || "none"}.`);
        if (out.late_orders) lines.push(`Late: ${(out.late_orders as { po_number: string; supplier: string; days_late: number }[]).map((p) => `${p.po_number} ${quoteValue(p.supplier)} ${p.days_late} days`).join("; ") || "none"}.`);
        if (out.slow_stock) lines.push(`Not sold in ${period_days} days: ${(out.slow_stock as { sku: string }[]).map((s) => s.sku).join(", ") || "none"}.`);
        if (out.value_by_supplier) lines.push(`Value by supplier: ${(out.value_by_supplier as { supplier: string; value: number }[]).map((v) => `${quoteValue(v.supplier)} ${v.value.toFixed(2)}`).join("; ")}.`);
        return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: out };
      } catch (error) {
        return databaseUnavailable("show_inventory_dashboard", tenant, error);
      }
    },
  );
}
