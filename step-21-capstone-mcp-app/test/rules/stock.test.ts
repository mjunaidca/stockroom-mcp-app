// Step 21: the stock rules (src/inventory/stock/rules.ts), no database.
import { describe, expect, it } from "vitest";
import {
  checkAdjustReason,
  checkNotBelowZero,
  needsReorder,
  reorderLine,
  reviewReorders,
  roundUpToPack,
  staffMayAdjust,
  stockValue,
  suggestedQty,
  suggestReorderPoint,
  type ReorderFacts,
  type SupplierTerms,
} from "../../src/inventory/stock/rules";

const SUMMIT: SupplierTerms = { supplierId: 1, name: "Summit Pipe & Fitting", leadTimeDays: 9, minOrderValue: 250, freeFreightOver: 1000 };
const CASCADE: SupplierTerms = { supplierId: 2, name: "Cascade HVAC", leadTimeDays: 10, minOrderValue: 500, freeFreightOver: null };

const item = (over: Partial<ReorderFacts> = {}): ReorderFacts => ({
  productId: 1,
  sku: "PEX-ELB-050",
  name: 'PEX elbow 1/2"',
  onHand: 12,
  onOrder: 0,
  inDraft: 0,
  reorderPoint: 20,
  reorderQty: 40,
  supplier: SUMMIT,
  packSize: 12,
  unitCost: 0.85,
  sold90: 540,
  stocked: true,
  ...over,
});

describe("needs reorder (SPEC.md 3.2)", () => {
  it("when available (on hand + on order) is at or under the reorder point", () => {
    expect(needsReorder(item({ onHand: 20 }))).toBe(true);
    expect(needsReorder(item({ onHand: 21 }))).toBe(false);
    expect(needsReorder(item({ onHand: 5, onOrder: 16 }))).toBe(false);
  });

  it("stock on a draft is NOT available: a draft alone doesn't stop the item needing reorder", () => {
    expect(needsReorder(item({ onHand: 5, inDraft: 100 }))).toBe(true);
  });

  it("never without a reorder point, and never for a special-order item", () => {
    expect(needsReorder(item({ reorderPoint: 0, onHand: 0 }))).toBe(false);
    expect(needsReorder(item({ stocked: false, onHand: 0 }))).toBe(false);
  });
});

describe("suggested quantity", () => {
  it("is reorder_qty rounded up to whole packs: the spec's example", () => {
    // 12 on hand, 0 on order, point 20, reorder qty 40 -> 48 (pack of 12).
    expect(suggestedQty(item())).toBe(48);
    expect(reorderLine(item()).reason).toBe("12 on hand, 0 on order, reorder point 20, buy 48 (pack of 12), 9 days lead time");
  });

  it("is raised so available ends ABOVE the reorder point when reorder_qty isn't enough", () => {
    // Shelf at -30 (a till over-sell): reorder qty 40 would leave 10, under 20.
    expect(suggestedQty(item({ onHand: -30, packSize: 1 }))).toBe(51);
    expect(-30 + 51).toBeGreaterThan(20);
  });

  it("subtracts what is already on a draft, and says 0 when the draft covers it", () => {
    expect(suggestedQty(item({ inDraft: 24 }))).toBe(24); // 40 - 24 = 16 -> 24 (2 packs)
    const covered = reorderLine(item({ inDraft: 60 }));
    expect(covered.qty).toBe(0);
    expect(covered.reason).toContain("60 already on a draft");
    expect(covered.reason).toContain("nothing more to buy");
  });

  it("rounds up to the pack, never down, and never below zero", () => {
    expect(roundUpToPack(1, 12)).toBe(12);
    expect(roundUpToPack(12, 12)).toBe(12);
    expect(roundUpToPack(13, 12)).toBe(24);
    expect(roundUpToPack(0, 12)).toBe(0);
    expect(roundUpToPack(-5, 12)).toBe(0);
    expect(roundUpToPack(7, 0)).toBe(7); // a bad pack size counts as 1
  });

  it("each line carries its cost from the preferred supplier", () => {
    expect(reorderLine(item()).lineTotal).toBe(40.8); // 48 x 0.85
    expect(reorderLine(item({ unitCost: null })).lineTotal).toBeNull();
  });
});

describe("suggested reorder point for an item that has none", () => {
  it("= ceil(avg daily sales over 90 days x (lead time + 7))", () => {
    // 540 / 90 = 6 a day; x (9 + 7) = 96.
    const s = suggestReorderPoint(item({ reorderPoint: 0 }));
    expect(s?.suggested).toBe(96);
    expect(s?.reason).toMatch(/sold 540 in 90 days \(6\.00 a day\) x \(9 days lead time \+ 7 days\) = 96/);
    // 10 sold: 0.111 a day x 16 = 1.78 -> 2.
    expect(suggestReorderPoint(item({ reorderPoint: 0, sold90: 10 }))?.suggested).toBe(2);
  });

  it("only without a reorder point, with sales, for a stocked item; no supplier covers just the week", () => {
    expect(suggestReorderPoint(item())).toBeNull();
    expect(suggestReorderPoint(item({ reorderPoint: 0, sold90: 0 }))).toBeNull();
    expect(suggestReorderPoint(item({ reorderPoint: 0, sold90: null }))).toBeNull();
    expect(suggestReorderPoint(item({ reorderPoint: 0, stocked: false }))).toBeNull();
    const noSupplier = suggestReorderPoint(item({ reorderPoint: 0, supplier: null }));
    expect(noSupplier?.suggested).toBe(42); // 6 a day x 7
    expect(noSupplier?.reason).toContain("no supplier set");
  });
});

describe("the review, grouped by supplier", () => {
  const products: ReorderFacts[] = [
    item({ productId: 1, sku: "PEX-ELB-050" }), // 48 x 0.85 = 40.80
    item({ productId: 2, sku: "PEX-TEE-050", unitCost: 1.1, onHand: 3 }), // 48 x 1.10 = 52.80
    item({ productId: 3, sku: "CAP-355", supplier: CASCADE, packSize: 10, unitCost: 9.2, onHand: 2, reorderPoint: 12, reorderQty: 30 }), // 30 x 9.2 = 276
    item({ productId: 4, sku: "ORPHAN-1", supplier: null, onHand: 0 }),
    item({ productId: 5, sku: "FULL-1", onHand: 500 }), // doesn't need reorder
    item({ productId: 6, sku: "NEW-1", reorderPoint: 0, sold90: 90 }), // suggestion only
  ];
  const review = reviewReorders(products);

  it("one group per preferred supplier, largest total first, with totals and gaps", () => {
    expect(review.bySupplier.map((g) => g.supplier.name)).toEqual(["Cascade HVAC", "Summit Pipe & Fitting"]);
    const summit = review.bySupplier[1]!;
    expect(summit.lines.map((l) => l.sku)).toEqual(["PEX-ELB-050", "PEX-TEE-050"]);
    expect(summit.total).toBe(93.6);
    expect(summit.gapToMinOrder).toBe(156.4);
    expect(summit.gapToFreeFreight).toBe(906.4);
    expect(summit.reason).toBe("2 lines, total 93.60, 156.40 under the 250.00 minimum order, 906.40 short of free freight");
    const cascade = review.bySupplier[0]!;
    expect(cascade.gapToMinOrder).toBe(224);
    expect(cascade.gapToFreeFreight).toBeNull();
    expect(cascade.reason).toContain("never ships free");
  });

  it("an item with no supplier is listed apart and can't be drafted", () => {
    expect(review.noSupplierSet.map((l) => l.sku)).toEqual(["ORPHAN-1"]);
    expect(review.noSupplierSet[0]!.reason).toContain("no supplier set");
  });

  it("items that don't need reorder are left out; a new seller gets a suggested point", () => {
    const all = [...review.bySupplier.flatMap((g) => g.lines), ...review.noSupplierSet].map((l) => l.sku);
    expect(all).not.toContain("FULL-1");
    expect(all).not.toContain("NEW-1");
    expect(review.suggestedReorderPoints.map((s) => [s.sku, s.suggested])).toEqual([["NEW-1", 16]]); // 1 a day x 16
  });

  it("a group at or over the minimum and free freight says so", () => {
    const big = reviewReorders([item({ reorderQty: 1200, packSize: 1 })]).bySupplier[0]!;
    expect(big.gapToMinOrder).toBe(0);
    expect(big.gapToFreeFreight).toBe(0);
    expect(big.reason).toContain("meets the minimum order, ships free");
  });
});

describe("adjustments (SPEC.md 3.5)", () => {
  const limits = { adjustLimitValue: 500, adjustLimitPct: 20, adjustLimitUnits: 5 };

  it("staff may adjust within BOTH limits: value <= 500 and units <= max(20% of on hand, 5)", () => {
    expect(staffMayAdjust({ qty: -5, unitCost: 10, onHand: 10, limits }).ok).toBe(true); // floor of 5 units
    expect(staffMayAdjust({ qty: -20, unitCost: 1, onHand: 100, limits }).ok).toBe(true); // 20% of 100
    expect(staffMayAdjust({ qty: 20, unitCost: 1, onHand: 100, limits }).ok).toBe(true); // either sign
  });

  it("over the size limit needs an admin, and the reason shows the numbers", () => {
    const d = staffMayAdjust({ qty: -6, unitCost: 1, onHand: 10, limits });
    expect(d.ok).toBe(false);
    expect(d.reason).toBe("Over the staff limit, so an admin must confirm it: 6 units against a limit of 5 (the larger of 20% of 10 on hand and 5 units).");
    expect(staffMayAdjust({ qty: -21, unitCost: 1, onHand: 100, limits }).ok).toBe(false);
  });

  it("over the value limit needs an admin even when the count of units is small", () => {
    const d = staffMayAdjust({ qty: -2, unitCost: 410, onHand: 10, limits });
    expect(d.ok).toBe(false);
    expect(d.reason).toContain("worth 820.00 against a limit of 500.00");
    expect(d.reason).not.toContain("units against"); // only the limit it broke
  });

  it("a negative shelf counts as 0 on hand for the percentage (only the unit floor applies)", () => {
    expect(staffMayAdjust({ qty: 5, unitCost: 1, onHand: -40, limits }).ok).toBe(true);
    expect(staffMayAdjust({ qty: 6, unitCost: 1, onHand: -40, limits }).ok).toBe(false);
  });

  it("the reason must fit the direction, and 'other' needs a note", () => {
    expect(checkAdjustReason(-2, "damaged").ok).toBe(true);
    expect(checkAdjustReason(2, "damaged")).toEqual({ ok: false, reason: '"damaged" takes stock off the shelf, so qty must be negative (for example -2).' });
    expect(checkAdjustReason(-1, "returned_to_supplier").ok).toBe(true);
    expect(checkAdjustReason(3, "found").ok).toBe(true);
    expect(checkAdjustReason(-3, "found").ok).toBe(false);
    expect(checkAdjustReason(1, "other").ok).toBe(false);
    expect(checkAdjustReason(1, "other", "  ").ok).toBe(false);
    expect(checkAdjustReason(1, "other", "miscounted at intake").ok).toBe(true);
    expect(checkAdjustReason(0, "found").ok).toBe(false);
  });

  it("a manual change may not take the shelf below zero", () => {
    expect(checkNotBelowZero(5, -5)).toEqual({ ok: true, reason: "5 on hand becomes 0" });
    const d = checkNotBelowZero(5, -6);
    expect(d.ok).toBe(false);
    expect(d.reason).toContain("can't go below zero");
  });

  it("stock value is on hand x current unit cost; a negative shelf or unknown cost is worth 0", () => {
    expect(stockValue(12, 0.85)).toBe(10.2);
    expect(stockValue(-3, 10)).toBe(0);
    expect(stockValue(12, null)).toBe(0);
  });
});
