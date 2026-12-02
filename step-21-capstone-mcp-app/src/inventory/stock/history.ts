// Step 21: stock_history, the ledger as people ask about it: "who took the
// wax rings off the books, when and why?" (CLIENT.md acceptance test 5). The
// ledger can't be edited (0003_inventory.sql), so this answer is the record.
import type { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "../../platform/db";
import { databaseUnavailable, readOnly } from "../../platform/server";
import type { TenantContext } from "../../platform/tenant";
import { fence, quoteValue } from "../../platform/untrusted";
import { findProduct, notFound, pickOne } from "../catalog";
import { MOVEMENT_KINDS } from "./queries";

// Who a user id is, by email, from the auth database (one query per reply).
export async function emailsFor(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)].filter((id) => !id.startsWith("demo") && !id.startsWith("auto"));
  const out = new Map<string, string>();
  if (!unique.length) return out;
  const { results } = await env.DB.prepare(`SELECT "id", "email" FROM "user" WHERE "id" IN (${unique.map(() => "?").join(", ")})`)
    .bind(...unique)
    .all<{ id: string; email: string }>();
  for (const r of results) out.set(r.id, r.email);
  return out;
}

export function registerStockHistory(server: McpServer, tenant: TenantContext): void {
  server.registerTool(
    "stock_history",
    {
      title: "Show a product's stock history",
      description:
        "Who changed the stock, when and why, stock history, what happened to it: lists one product's stock movements, newest first: deliveries, sales, adjustments and counts, each with the change, the reason, where it came from and who recorded it. " +
        "The history can't be edited, so this is the record. Any member may read it.",
      inputSchema: z.object({
        sku: z.string().trim().min(1).max(80).describe("The product's SKU, or words from its name."),
        kind: z.enum(MOVEMENT_KINDS).optional().describe("Only this kind: received, sold, adjusted or counted."),
        limit: z.number().int().min(1).max(50).default(20),
      }),
      outputSchema: z.object({
        sku: z.string(),
        name: z.string(),
        on_hand: z.number(),
        movements: z.array(
          z.object({
            at: z.string().describe("When, ISO 8601 UTC."),
            kind: z.string(),
            change: z.number(),
            reason: z.string().nullable(),
            source: z.string().describe("delivery, sales_import, count, count_import or manual, with its reference."),
            by: z.string().describe("Who recorded it: an email, or the import or demo that did."),
          }),
        ),
      }),
      annotations: readOnly,
    },
    async ({ sku, kind, limit }) => {
      try {
        const out = await forTenant(tenant, "read", async (tx) => {
          const found = await findProduct(tx, sku);
          if (found.kind === "none") return { error: notFound("product", sku) };
          if (found.kind === "many") return { error: pickOne("product", sku, found.candidates.map((c) => ({ label: `${c.sku} ${c.name}` }))) };
          const p = found.item;
          const rows = await tx.query<{ at: string; kind: string; qty: number; reason: string | null; source_type: string; source_ref: string | null; user_id: string }>(
            `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at, kind, qty, reason, source_type, source_ref, user_id
               FROM stock_movements WHERE org_id = $1 AND product_id = $2 AND ($3::text IS NULL OR kind = $3)
              ORDER BY created_at DESC, movement_id DESC LIMIT $4`,
            [tx.orgId, p.productId, kind ?? null, limit],
          );
          const [level] = await tx.query<{ on_hand: number }>("SELECT on_hand FROM stock_levels WHERE org_id = $1 AND product_id = $2", [tx.orgId, p.productId]);
          return { p, rows, onHand: level?.on_hand ?? 0 };
        });
        if ("error" in out) return { content: [{ type: "text", text: out.error! }], isError: true };
        const who = await emailsFor(out.rows.map((r) => r.user_id));
        const movements = out.rows.map((r) => ({
          at: r.at,
          kind: r.kind,
          change: r.qty,
          reason: r.reason,
          source: r.source_ref ? `${r.source_type} ${r.source_ref}` : r.source_type,
          by: who.get(r.user_id) ?? r.user_id,
        }));
        // A slip number or a till reference is typed by a person or comes from a
        // CSV, so it is quoted as data, never plain prose (Codex round 2).
        const sourceText = (r: (typeof out.rows)[number]) => (r.source_ref ? `${r.source_type} ${quoteValue(r.source_ref)}` : r.source_type);
        const lines = out.rows.map((r, i) => { const m = movements[i]!; return `- ${m.at.slice(0, 16).replace("T", " ")} ${m.kind} ${m.change > 0 ? "+" : ""}${m.change} (${sourceText(r)}) by ${m.by}`; });
        const reasons = fence(
          "Reasons people typed",
          movements.filter((m) => m.reason && m.kind === "adjusted").map((m) => ({ label: m.at.slice(0, 16).replace("T", " "), value: m.reason! })),
        );
        const text = `${out.p.sku} ${quoteValue(out.p.name)}: ${out.onHand} on hand now.${movements.length ? `\n${lines.join("\n")}` : " No movements yet."}${reasons ? `\n${reasons}` : ""}`;
        return { content: [{ type: "text", text }], structuredContent: { sku: out.p.sku, name: out.p.name, on_hand: out.onHand, movements } };
      } catch (error) {
        return databaseUnavailable("stock_history", tenant, error);
      }
    },
  );
}
