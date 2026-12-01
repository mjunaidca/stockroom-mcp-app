// Step 21: save_supplier (SPEC.md 5): add or change a supplier. Admins only.
// Registered for ONE caller: `tenant` comes from the verified token.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant } from "../../platform/db";
import { adminOnly, databaseUnavailable } from "../../platform/server";
import { atLeast, logEvent, type TenantContext } from "../../platform/tenant";
import { fence, plainLine } from "../../platform/untrusted";

interface SupplierRow {
  name: string;
  lead_time_days: number;
  min_order_value: number;
  free_freight_over: number | null;
  payment_terms: string | null;
  contact_email: string | null;
}

export function registerSupplierTools(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "save_supplier",
    {
      title: "Add or change a supplier",
      description:
        "Add a supplier, change a supplier's lead time, minimum order, free-freight amount, payment terms or email: creates the supplier if the name is new (letter case ignored), or updates it. Admins only. Give only what changes.",
      inputSchema: z.object({
        name: plainLine(120).describe("The supplier's name, as people say it."),
        lead_time_days: z.number().int().min(0).max(180).optional().describe("Days from sending a PO to the goods arriving."),
        min_order_value: z.number().min(0).max(1_000_000).optional().describe("The smallest order they accept."),
        free_freight_over: z.number().positive().max(1_000_000).nullable().optional().describe("Orders above this ship free; null = never."),
        payment_terms: plainLine(60).optional().describe('Such as "Net 30".'),
        contact_email: z.string().trim().toLowerCase().email().max(254).optional(),
      }),
      outputSchema: z.object({
        name: z.string(),
        created: z.boolean(),
        lead_time_days: z.number(),
        min_order_value: z.number(),
        free_freight_over: z.number().nullable(),
        payment_terms: z.string().nullable(),
        contact_email: z.string().nullable(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      if (!atLeast(tenant.role, "admin")) return adminOnly("add or change suppliers", tenant.role);
      try {
        const saved = await forTenant(tenant, "write", async (tx) => {
          const [existing] = await tx.query<{ supplier_id: number }>("SELECT supplier_id FROM suppliers WHERE org_id = $1 AND lower(name) = lower($2)", [tx.orgId, input.name]);
          const params = [
            tx.orgId,
            input.lead_time_days ?? null,
            input.min_order_value ?? null,
            input.free_freight_over !== undefined,
            input.free_freight_over ?? null,
            input.payment_terms ?? null,
            input.contact_email ?? null,
          ];
          const cols = `name, lead_time_days, min_order_value::float8 AS min_order_value, free_freight_over::float8 AS free_freight_over, payment_terms, contact_email`;
          if (existing) {
            const [row] = await tx.query<SupplierRow>(
              `UPDATE suppliers SET lead_time_days = coalesce($2::smallint, lead_time_days), min_order_value = coalesce($3::numeric, min_order_value),
                      free_freight_over = CASE WHEN $4 THEN $5::numeric ELSE free_freight_over END,
                      payment_terms = coalesce($6, payment_terms), contact_email = coalesce($7, contact_email)
                WHERE org_id = $1 AND supplier_id = $8 RETURNING ${cols}`,
              [...params, existing.supplier_id],
            );
            return { ...row!, created: false };
          }
          const [row] = await tx.query<SupplierRow>(
            `INSERT INTO suppliers (org_id, name, lead_time_days, min_order_value, free_freight_over, payment_terms, contact_email)
             VALUES ($1, $8, coalesce($2::smallint, 7), coalesce($3::numeric, 0), CASE WHEN $4 THEN $5::numeric END, $6, $7) RETURNING ${cols}`,
            [...params, input.name],
          );
          return { ...row!, created: true };
        });
        logEvent(tenant, "supplier_saved", { created: saved.created });
        const text =
          `${saved.created ? "Added" : "Updated"} the supplier: lead time ${saved.lead_time_days} days, minimum order ${saved.min_order_value}, ` +
          `free freight ${saved.free_freight_over === null ? "never" : `over ${saved.free_freight_over}`}.\n` +
          fence("Supplier details", [
            { label: "name", value: String(saved.name) },
            ...(saved.payment_terms ? [{ label: "payment terms", value: String(saved.payment_terms) }] : []),
          ]);
        return { content: [{ type: "text", text }], structuredContent: saved };
      } catch (error) {
        return databaseUnavailable("save_supplier", tenant, error);
      }
    },
  );
}
