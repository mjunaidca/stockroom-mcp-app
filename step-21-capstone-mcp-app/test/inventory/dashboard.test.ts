// Step 21: show_inventory_dashboard on Ridgeline's demo: every part, and the
// numbers agree with the other tools (one set of rules).
import { beforeAll, describe, expect, it } from "vitest";
import { callTool } from "../helpers";
import { newUser, type TestUser } from "../users";
import { seedDemo, withInvDb } from "./db";

let owner: TestUser;
beforeAll(async () => {
  owner = await newUser("dash-owner");
  await seedDemo(owner.orgId, "ridgeline");
});

type Dash = {
  currency: string;
  kpis: { stock_value: number; products_low: number; open_pos: number; late_pos: number; awaiting_approval: number; count_needed: number };
  low_stock: { sku: string }[];
  late_orders: { po_number: string; days_late: number }[];
  slow_stock: { sku: string; on_hand: number }[];
  value_by_supplier: { supplier: string; value: number }[];
};

describe("show_inventory_dashboard", () => {
  it("by default: kpis, low stock and late orders", async () => {
    const r = await callTool("show_inventory_dashboard", {}, owner);
    const d = r.result!.structuredContent as Dash;
    expect(Object.keys(d).sort()).toEqual(["currency", "kpis", "late_orders", "low_stock"]);
    expect(d.currency).toBe("USD");
    expect(d.kpis).toMatchObject({ open_pos: 6, late_pos: 3, awaiting_approval: 1 });
    expect(d.late_orders.map((p) => p.po_number)).toEqual(["PO-2", "PO-4", "PO-3"]); // most days late first (10, 8, 4)
    expect(r.result!.content[0]!.text).toMatch(/^Stock value \d+\.\d{2} USD; \d+ products low; 6 open POs \(3 late, 1 waiting for approval\)/);
  });

  it("the low count is the same list check_stock gives, and the stock value is on hand x current cost", async () => {
    const d = (await callTool("show_inventory_dashboard", { parts: ["kpis", "low_stock", "value_by_supplier"] }, owner)).result!.structuredContent as Dash;
    const lowText = (await callTool("check_stock", { only_low: true }, owner)).result!.content[0]!.text;
    expect(d.kpis.products_low).toBe(Number(/^(\d+) product\(s\) need reordering/.exec(lowText)![1]));
    const value = await withInvDb(async (db) =>
      (
        await db.query<{ v: number }>(
          `SELECT coalesce(sum(greatest(l.on_hand, 0) * si.unit_cost), 0)::float8 AS v
             FROM stock_levels l JOIN stock_settings ss USING (org_id, product_id)
             JOIN supplier_items si ON si.org_id = ss.org_id AND si.supplier_id = ss.preferred_supplier_id AND si.product_id = ss.product_id
            WHERE l.org_id = $1`,
          [owner.orgId],
        )
      ).rows[0]!.v,
    );
    expect(d.kpis.stock_value).toBeCloseTo(value, 1);
    expect(d.value_by_supplier.reduce((s, v) => s + v.value, 0)).toBeCloseTo(value, 1);
  });

  it("slow stock: stocked items on the shelf that didn't sell in the period", async () => {
    const d = (await callTool("show_inventory_dashboard", { parts: ["slow_stock"], period_days: 30 }, owner)).result!.structuredContent as Dash;
    expect(Object.keys(d).sort()).toEqual(["currency", "slow_stock"]);
    expect(d.slow_stock.every((s) => s.on_hand > 0)).toBe(true);
  });

  it("an empty company gets zeros, not an error", async () => {
    const empty = await newUser("dash-empty");
    const d = (await callTool("show_inventory_dashboard", {}, empty)).result!.structuredContent as Dash;
    expect(d.kpis).toEqual({ stock_value: 0, products_low: 0, open_pos: 0, late_pos: 0, awaiting_approval: 0, count_needed: 0 });
  });
});
