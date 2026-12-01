// Step 21: company B, through the app's own forTenant, can neither read nor
// write company A's inventory: not by asking for A's ids, not by guessing
// them, not by naming A's org_id on a row.
//
// Two guards are tested apart: row-level security (the policy hides A's rows
// and refuses rows with A's org_id) and the composite keys (org_id first in
// every key, so B's rows can't point at A's).
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant, type TenantTx } from "../../src/platform/db";
import { recordMovement } from "../../src/inventory/stock/queries";
import { inventoryRoute, newOrgId, seedDemo, withInvDb } from "./db";

const A = newOrgId("iso_a");
const B = newOrgId("iso_b");
const asB = <T>(work: (tx: TenantTx) => Promise<T>) => forTenant(inventoryRoute(B), "write", work);

// A's ids, read as the owner: what an attacker in company B would guess.
let a: { productId: number; supplierId: number; poId: number; poNumber: string; slip: string };
let b: { productId: number; supplierId: number; poId: number };

async function codeOf(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
  throw new Error("expected this to fail, but it ran");
}

beforeAll(async () => {
  await seedDemo(A, "ridgeline");
  await seedDemo(B, "gulf");
  const ids = async (org: string) =>
    withInvDb(async (db) => {
      const { rows } = await db.query(
        `SELECT p.product_id, s.supplier_id, po.po_id, po.po_number, d.slip_number
           FROM purchase_orders po
           JOIN purchase_order_lines l ON l.org_id = po.org_id AND l.po_id = po.po_id
           JOIN products p ON p.org_id = l.org_id AND p.product_id = l.product_id
           JOIN suppliers s ON s.org_id = po.org_id AND s.supplier_id = po.supplier_id
           LEFT JOIN deliveries d ON d.org_id = po.org_id AND d.po_id = po.po_id
          WHERE po.org_id = $1 AND po.status = 'received' LIMIT 1`,
        [org],
      );
      return rows[0];
    });
  const ra = await ids(A);
  a = { productId: ra.product_id, supplierId: ra.supplier_id, poId: ra.po_id, poNumber: ra.po_number, slip: ra.slip_number };
  const rb = await ids(B);
  b = { productId: rb.product_id, supplierId: rb.supplier_id, poId: rb.po_id };
});

describe("company B can't read company A's inventory", () => {
  it("A's rows don't exist for B, even by A's exact ids", async () => {
    const seen = await forTenant(inventoryRoute(B), "read", async (tx) => ({
      // Deliberately WITHOUT "org_id = $1": the policy alone must hide A's rows.
      product: await tx.query("SELECT * FROM products WHERE product_id = $1", [a.productId]),
      supplier: await tx.query("SELECT * FROM suppliers WHERE supplier_id = $1", [a.supplierId]),
      item: await tx.query("SELECT * FROM supplier_items WHERE supplier_id = $1", [a.supplierId]),
      po: await tx.query("SELECT * FROM purchase_orders WHERE po_id = $1", [a.poId]),
      // A's PO number names B's OWN PO of that number (numbers are per company), never A's.
      poNumber: await tx.query("SELECT * FROM purchase_orders WHERE po_number = $1 AND org_id <> $2", [a.poNumber, B]),
      lines: await tx.query("SELECT * FROM purchase_order_lines WHERE po_id = $1", [a.poId]),
      delivery: await tx.query("SELECT * FROM deliveries WHERE slip_number = $1", [a.slip]),
      level: await tx.query("SELECT * FROM stock_levels WHERE product_id = $1", [a.productId]),
      moves: await tx.query("SELECT * FROM stock_movements WHERE product_id = $1", [a.productId]),
      settings: await tx.query("SELECT * FROM stock_settings WHERE product_id = $1", [a.productId]),
    }));
    for (const [what, rows] of Object.entries(seen)) expect({ what, rows }).toEqual({ what, rows: [] });
  });

  it("B sees its own PO-1, never A's PO-1: numbers are per company", async () => {
    const rows = await forTenant(inventoryRoute(B), "read", (tx) => tx.query<{ org_id: string }>("SELECT org_id FROM purchase_orders WHERE po_number = 'PO-1'"));
    expect(rows.map((r) => r.org_id)).toEqual([B]);
  });
});

describe("company B can't write company A's inventory", () => {
  it("a row that names A's org_id is refused on every table B may write", async () => {
    const attempts: [string, string, unknown[]][] = [
      ["products", "INSERT INTO products (org_id, sku, name) VALUES ($1, 'EVIL-1', 'Planted')", [A]],
      ["suppliers", "INSERT INTO suppliers (org_id, name) VALUES ($1, 'Planted Supplier')", [A]],
      ["supplier_items", "INSERT INTO supplier_items (org_id, supplier_id, product_id, unit_cost) VALUES ($1, $2, $3, 1)", [A, a.supplierId, a.productId]],
      ["stock_settings", "INSERT INTO stock_settings (org_id, product_id) VALUES ($1, $2)", [A, a.productId]],
      ["stock_movements", "INSERT INTO stock_movements (org_id, product_id, kind, qty, reason, source_type, user_id) VALUES ($1, $2, 'adjusted', -5, 'x', 'manual', 'u')", [A, a.productId]],
      ["purchase_orders", "INSERT INTO purchase_orders (org_id, supplier_id, created_by) VALUES ($1, $2, 'u')", [A, a.supplierId]],
      ["purchase_order_lines", "INSERT INTO purchase_order_lines (org_id, po_id, product_id, supplier_id, qty_ordered, unit_cost) VALUES ($1, $2, $3, $4, 1, 1)", [A, a.poId, a.productId, a.supplierId]],
      ["deliveries", "INSERT INTO deliveries (org_id, po_id, slip_number, received_by) VALUES ($1, $2, 'SLIP-EVIL', 'u')", [A, a.poId]],
      ["company_settings", "INSERT INTO company_settings (org_id, updated_by) VALUES ($1, 'u') ON CONFLICT DO NOTHING", [A]],
      ["imports", "INSERT INTO imports (org_id, kind, started_by, row_count, batch_count) VALUES ($1, 'count', 'u', 1, 1)", [A]],
      ["audit_log", "INSERT INTO audit_log (org_id, user_id, tool, outcome, request_id) VALUES ($1, 'u', 'evil', 'ok', 'r')", [A]],
    ];
    for (const [table, sql, params] of attempts) {
      // 42501: new row violates row-level security policy.
      expect({ table, code: await codeOf(() => asB((tx) => tx.query(sql, params))) }).toEqual({ table, code: "42501" });
    }
  });

  it("updates and deletes aimed at A's rows touch nothing", async () => {
    const touched = await asB(async (tx) => ({
      product: (await tx.query("UPDATE products SET name = 'Hacked' WHERE product_id = $1 RETURNING 1", [a.productId])).length,
      supplier: (await tx.query("UPDATE suppliers SET lead_time_days = 180 WHERE supplier_id = $1 RETURNING 1", [a.supplierId])).length,
      cost: (await tx.query("UPDATE supplier_items SET unit_cost = 0 WHERE supplier_id = $1 RETURNING 1", [a.supplierId])).length,
      po: (await tx.query("UPDATE purchase_orders SET status = 'cancelled' WHERE po_id = $1 RETURNING 1", [a.poId])).length,
      line: (await tx.query("DELETE FROM purchase_order_lines WHERE po_id = $1 RETURNING 1", [a.poId])).length,
      flag: (await tx.query("UPDATE stock_levels SET count_needed = true WHERE product_id = $1 RETURNING 1", [a.productId])).length,
    }));
    expect(touched).toEqual({ product: 0, supplier: 0, cost: 0, po: 0, line: 0, flag: 0 });
    const still = await withInvDb((db) => db.query("SELECT name FROM products WHERE org_id = $1 AND product_id = $2", [A, a.productId]));
    expect(still.rows[0].name).not.toBe("Hacked");
  });

  it("B's own rows can't point at A's: org_id is first in every key", async () => {
    // 23503: foreign key violation. (B, A's id) is not a row of B's.
    const refs: [string, () => Promise<unknown>][] = [
      ["move A's product", () => asB((tx) => recordMovement(tx, { productId: a.productId, kind: "received", qty: 5, unitCost: 1, sourceType: "delivery", userId: "u" }))],
      ["sell from A's supplier", () => asB((tx) => tx.query("INSERT INTO supplier_items (org_id, supplier_id, product_id, unit_cost) VALUES ($1, $2, $3, 1)", [B, a.supplierId, b.productId]))],
      ["order from A's supplier", () => asB((tx) => tx.query("INSERT INTO purchase_orders (org_id, supplier_id, created_by) VALUES ($1, $2, 'u')", [B, a.supplierId]))],
      ["add a line to A's PO", () => asB((tx) => tx.query("INSERT INTO purchase_order_lines (org_id, po_id, product_id, supplier_id, qty_ordered, unit_cost) VALUES ($1, $2, $3, $4, 1, 1)", [B, a.poId, b.productId, b.supplierId]))],
      ["receive against A's PO", () => asB((tx) => tx.query("INSERT INTO deliveries (org_id, po_id, slip_number, received_by) VALUES ($1, $2, 'SLIP-X', 'u')", [B, a.poId]))],
      ["prefer A's supplier", () => asB((tx) => tx.query("UPDATE stock_settings SET preferred_supplier_id = $1 WHERE product_id = $2", [a.supplierId, b.productId]))],
    ];
    for (const [what, attempt] of refs) expect({ what, code: await codeOf(attempt) }).toEqual({ what, code: "23503" });
  });

  it("a PO line must be for the PO's own supplier, and an item that supplier sells", async () => {
    // B's draft is for one supplier; a line naming another of B's suppliers
    // (even one that sells the item) is refused by the (po, supplier) key.
    const code = await codeOf(() =>
      asB(async (tx) => {
        const [draft] = await tx.query<{ po_id: number; supplier_id: number }>("SELECT po_id, supplier_id FROM purchase_orders WHERE status = 'draft' LIMIT 1");
        const [other] = await tx.query<{ supplier_id: number; product_id: number }>(
          "SELECT supplier_id, product_id FROM supplier_items WHERE supplier_id <> $1 LIMIT 1",
          [draft!.supplier_id],
        );
        await tx.query(
          "INSERT INTO purchase_order_lines (org_id, po_id, product_id, supplier_id, qty_ordered, unit_cost) VALUES ($1, $2, $3, $4, 1, 1)",
          [B, draft!.po_id, other!.product_id, other!.supplier_id],
        );
      }),
    );
    expect(code).toBe("23503");
  });
});
