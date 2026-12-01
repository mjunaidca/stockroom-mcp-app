// Step 21: stock changes only through movements, and on hand always equals
// the sum of them (the ledger rule in 0003_inventory.sql).
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant, type TenantTx } from "../../src/platform/db";
import { recordCount, recordMovement } from "../../src/inventory/stock/queries";
import { asInvConnector, inventoryRoute, newOrgId, seedDemo, withInvDb } from "./db";

const org = newOrgId("moves");
const route = inventoryRoute(org);
const write = <T>(work: (tx: TenantTx) => Promise<T>) => forTenant(route, "write", work);
let productId = 0;

// Postgres error code of a statement that must fail.
async function codeOf(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
  throw new Error("expected this to fail, but it ran");
}

// on_hand vs the ledger, for every product of the company.
async function ledgerMismatches(orgId: string) {
  return withInvDb(async (db) => {
    const { rows } = await db.query<{ product_id: number; on_hand: number; ledger: number }>(
      `SELECT p.product_id, coalesce(l.on_hand, 0) AS on_hand, coalesce(sum(m.qty), 0)::int AS ledger
         FROM products p
         LEFT JOIN stock_levels l ON l.org_id = p.org_id AND l.product_id = p.product_id
         LEFT JOIN stock_movements m ON m.org_id = p.org_id AND m.product_id = p.product_id
        WHERE p.org_id = $1
        GROUP BY p.product_id, l.on_hand`,
      [orgId],
    );
    return { products: rows.length, mismatches: rows.filter((r) => r.on_hand !== r.ledger) };
  });
}

beforeAll(async () => {
  await seedDemo(org, "ridgeline");
  // A fresh product with no history, for the sequence below.
  productId = await withInvDb(async (db) => {
    const { rows } = await db.query<{ product_id: number }>(
      "INSERT INTO products (org_id, sku, name) VALUES ($1, 'TEST-LEDGER', 'Ledger test item') RETURNING product_id",
      [org],
    );
    return rows[0]!.product_id;
  });
});

describe("the stock ledger", () => {
  it("the seeded demo already balances: on hand = sum(movements) for every product", async () => {
    const { products, mismatches } = await ledgerMismatches(org);
    expect(products).toBeGreaterThanOrEqual(60);
    expect(mismatches).toEqual([]);
  });

  it("a mixed sequence keeps on hand equal to the sum of movements", async () => {
    const user = "user-moves";
    await write(async (tx) => {
      expect((await recordMovement(tx, { productId, kind: "received", qty: 10, unitCost: 2.5, sourceType: "delivery", sourceRef: "PO-T/SLIP-1", userId: user })).onHand).toBe(10);
      expect((await recordMovement(tx, { productId, kind: "sold", qty: -3, sourceType: "manual", userId: user })).onHand).toBe(7);
      expect((await recordMovement(tx, { productId, kind: "adjusted", qty: -2, reason: "Two crushed in the van", sourceType: "manual", userId: user })).onHand).toBe(5);
    });
    // A count of 4 when the books say 5 records a -1 correction.
    const count = await write((tx) => recordCount(tx, { productId, counted: 4, sourceType: "count", userId: user }));
    expect(count).toMatchObject({ recorded: true, difference: -1, onHand: 4 });
    await write((tx) => recordMovement(tx, { productId, kind: "received", qty: 5, unitCost: 2.5, sourceType: "delivery", sourceRef: "PO-T/SLIP-2", userId: user }));
    // The till sold 12 of the 9 on the shelf: allowed (the shelf is wrong, not
    // the sale), and the item is flagged for a count.
    const tillSale = await write((tx) => recordMovement(tx, { productId, kind: "sold", qty: -12, sourceType: "sales_import", sourceRef: "till-2026-12-01#7", userId: user }));
    expect(tillSale).toEqual({ recorded: true, onHand: -3, countNeeded: true });
    // The same till line delivered again (queues are at least once) moves nothing.
    const again = await write((tx) => recordMovement(tx, { productId, kind: "sold", qty: -12, sourceType: "sales_import", sourceRef: "till-2026-12-01#7", userId: user }));
    expect(again).toEqual({ recorded: false, onHand: -3, countNeeded: true });
    // A delivery into a negative shelf is fine; it doesn't clear the flag.
    expect((await write((tx) => recordMovement(tx, { productId, kind: "received", qty: 1, unitCost: 2.5, sourceType: "delivery", sourceRef: "PO-T/SLIP-3", userId: user }))).onHand).toBe(-2);
    // Counting settles it.
    const recount = await write((tx) => recordCount(tx, { productId, counted: 6, sourceType: "count", userId: user }));
    expect(recount).toMatchObject({ difference: 8, onHand: 6, countNeeded: false });

    const { mismatches } = await ledgerMismatches(org);
    expect(mismatches).toEqual([]);
    const { rows } = await withInvDb((db) => db.query("SELECT count(*)::int AS n FROM stock_movements WHERE org_id = $1 AND product_id = $2", [org, productId]));
    expect(rows[0].n).toBe(8);
  });

  it("a count that matches the shelf moves nothing but clears the flag", async () => {
    await withInvDb((db) => db.query("UPDATE stock_levels SET count_needed = true WHERE org_id = $1 AND product_id = $2", [org, productId]));
    const result = await write((tx) => recordCount(tx, { productId, counted: 6, sourceType: "count", userId: "user-moves" }));
    expect(result).toEqual({ recorded: false, difference: 0, onHand: 6, countNeeded: false });
  });

  it("anything but a till sale that would take stock below zero is refused, and nothing is kept", async () => {
    const user = "user-moves";
    expect(await codeOf(() => write((tx) => recordMovement(tx, { productId, kind: "sold", qty: -7, sourceType: "manual", userId: user })))).toBe("23514");
    expect(await codeOf(() => write((tx) => recordMovement(tx, { productId, kind: "adjusted", qty: -7, reason: "lost", sourceType: "manual", userId: user })))).toBe("23514");
    const { mismatches } = await ledgerMismatches(org);
    expect(mismatches).toEqual([]);
    const level = await withInvDb((db) => db.query("SELECT on_hand FROM stock_levels WHERE org_id = $1 AND product_id = $2", [org, productId]));
    expect(level.rows[0].on_hand).toBe(6);
  });

  it("the input checks catch what the database would only half-explain", async () => {
    await expect(write((tx) => recordMovement(tx, { productId, kind: "received", qty: -1, sourceType: "delivery", userId: "u" }))).rejects.toThrow(/positive/);
    await expect(write((tx) => recordMovement(tx, { productId, kind: "adjusted", qty: 1, sourceType: "manual", userId: "u" }))).rejects.toThrow(/reason/);
    await expect(write((tx) => recordMovement(tx, { productId, kind: "sold", qty: 0, sourceType: "manual", userId: "u" }))).rejects.toThrow(/0/);
  });

  it("history can't be rewritten: the connector can't update or delete movements or set on hand", async () => {
    await asInvConnector(async (db) => {
      await db.query("BEGIN");
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
      for (const sql of [
        "UPDATE stock_movements SET qty = 100 WHERE org_id = $1",
        "DELETE FROM stock_movements WHERE org_id = $1",
        "UPDATE stock_levels SET on_hand = 100 WHERE org_id = $1",
        "INSERT INTO stock_levels (org_id, product_id, on_hand) VALUES ($1, 1, 5)",
      ]) {
        await db.query("SAVEPOINT s");
        const code = await codeOf(() => db.query(sql, [org]));
        expect(code, sql).toBe("42501");
        await db.query("ROLLBACK TO SAVEPOINT s");
      }
      await db.query("ROLLBACK");
    });
  });

  it("not even the owner can update or delete a movement (the append-only trigger)", async () => {
    await withInvDb(async (db) => {
      expect(await codeOf(() => db.query("UPDATE stock_movements SET qty = 100 WHERE org_id = $1", [org]))).toBe("23001");
      expect(await codeOf(() => db.query("DELETE FROM stock_movements WHERE org_id = $1", [org]))).toBe("23001");
    });
  });
});
