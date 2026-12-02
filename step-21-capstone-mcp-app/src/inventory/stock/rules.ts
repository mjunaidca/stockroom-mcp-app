// Step 21: the stock rules (SPEC.md 3.2 reorder, 3.5 adjustments), as pure
// functions: numbers in, a decision and a reason out. No database, no clock,
// no request. The tools read the facts in one forTenant transaction, call
// these, and act on the answer; the tests in test/rules/ check every rule
// without Postgres.
//
// Why a separate layer: the maths is the part a client will argue about
// ("why 48 and not 40?"), so it lives in one small file whose every branch
// has a test, and every answer carries the sentence that explains it.

// ------------------------------------------------------------------ reorder

export interface SupplierTerms {
  supplierId: number;
  name: string;
  leadTimeDays: number;
  minOrderValue: number;
  // null: freight is never free.
  freeFreightOver: number | null;
}

// One product, as the reorder review sees it. Every quantity is in the
// product's own unit.
export interface ReorderFacts {
  productId: number;
  sku: string;
  name: string;
  onHand: number;
  // Ordered minus received, on approved, sent and part-received POs.
  onOrder: number;
  // On draft or submitted POs: shown, never counted as available.
  inDraft: number;
  // 0 means "no reorder point set" (the column default).
  reorderPoint: number;
  reorderQty: number;
  // The preferred supplier and what this item costs from them, or null.
  supplier: SupplierTerms | null;
  packSize: number;
  unitCost: number | null;
  // Units sold in the last 90 days (from the ledger); null if never sold.
  sold90: number | null;
  // false = special order only: never suggested.
  stocked: boolean;
}

export interface ReorderLine {
  productId: number;
  sku: string;
  name: string;
  onHand: number;
  onOrder: number;
  inDraft: number;
  available: number;
  reorderPoint: number;
  // What to buy, in units, already rounded up to whole packs. 0 = covered
  // by what is already on a draft.
  qty: number;
  packSize: number;
  unitCost: number | null;
  lineTotal: number | null;
  reason: string;
}

export interface SupplierGroup {
  supplier: SupplierTerms;
  lines: ReorderLine[];
  total: number;
  // How much more to order to reach the supplier's minimum, and free freight
  // (null: this supplier never ships free). 0 = already there.
  gapToMinOrder: number;
  gapToFreeFreight: number | null;
  reason: string;
}

export interface SuggestedReorderPoint {
  productId: number;
  sku: string;
  name: string;
  suggested: number;
  reason: string;
}

export interface ReorderReview {
  bySupplier: SupplierGroup[];
  // Needs reordering, but has no preferred supplier: can't be drafted.
  noSupplierSet: ReorderLine[];
  // Has no reorder point but sells: a point a manager can accept with save_product.
  suggestedReorderPoints: SuggestedReorderPoint[];
}

export const SALES_WINDOW_DAYS = 90;
// The safety margin in the suggested reorder point: lead time plus a week.
export const SAFETY_DAYS = 7;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const money = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

export const available = (f: Pick<ReorderFacts, "onHand" | "onOrder">) => f.onHand + f.onOrder;

// Needs reorder: it has a reorder point and what is on the shelf plus what is
// on its way is at or under it. Special-order items never do.
export function needsReorder(f: ReorderFacts): boolean {
  return f.stocked && f.reorderPoint > 0 && available(f) <= f.reorderPoint;
}

export const roundUpToPack = (qty: number, packSize: number) => (qty <= 0 ? 0 : Math.ceil(qty / Math.max(1, packSize)) * Math.max(1, packSize));

// Suggested qty = reorder_qty, raised so available ends ABOVE the reorder
// point, minus what is already on a draft, rounded up to the pack size.
export function suggestedQty(f: ReorderFacts): number {
  const toClearThePoint = f.reorderPoint - available(f) + 1;
  const wanted = Math.max(f.reorderQty, toClearThePoint) - f.inDraft;
  return roundUpToPack(wanted, f.packSize);
}

export function reorderLine(f: ReorderFacts): ReorderLine {
  const qty = suggestedQty(f);
  const avail = available(f);
  const parts = [`${f.onHand} on hand`, `${f.onOrder} on order`];
  if (f.inDraft > 0) parts.push(`${f.inDraft} already on a draft`);
  parts.push(`reorder point ${f.reorderPoint}`);
  if (qty === 0) parts.push("nothing more to buy: the draft covers it");
  else parts.push(`buy ${qty}${f.packSize > 1 ? ` (pack of ${f.packSize})` : ""}`);
  if (f.supplier) parts.push(`${plural(f.supplier.leadTimeDays, "day")} lead time`);
  else parts.push("no supplier set");
  return {
    productId: f.productId,
    sku: f.sku,
    name: f.name,
    onHand: f.onHand,
    onOrder: f.onOrder,
    inDraft: f.inDraft,
    available: avail,
    reorderPoint: f.reorderPoint,
    qty,
    packSize: f.packSize,
    unitCost: f.unitCost,
    lineTotal: f.unitCost === null ? null : Math.round(qty * f.unitCost * 100) / 100,
    reason: parts.join(", "),
  };
}

// A reorder point for an item that has none but sold in the last 90 days:
// cover the supplier's lead time plus a week at the average daily rate.
// Without a supplier the lead time is unknown, so only the week is covered
// (and the reason says so).
export function suggestReorderPoint(f: ReorderFacts): SuggestedReorderPoint | null {
  if (!f.stocked || f.reorderPoint > 0 || !f.sold90 || f.sold90 <= 0) return null;
  const perDay = f.sold90 / SALES_WINDOW_DAYS;
  const lead = f.supplier?.leadTimeDays ?? 0;
  const suggested = Math.ceil(perDay * (lead + SAFETY_DAYS));
  return {
    productId: f.productId,
    sku: f.sku,
    name: f.name,
    suggested,
    reason:
      `sold ${f.sold90} in ${SALES_WINDOW_DAYS} days (${perDay.toFixed(2)} a day) x (${f.supplier ? plural(lead, "day") + " lead time" : "no supplier set, so no lead time"} + ${SAFETY_DAYS} days) = ${suggested}` +
      "; a manager can save it with save_product",
  };
}

export function supplierGroup(supplier: SupplierTerms, lines: ReorderLine[]): SupplierGroup {
  const total = Math.round(lines.reduce((sum, l) => sum + (l.lineTotal ?? 0), 0) * 100) / 100;
  const gapToMinOrder = Math.max(0, Math.round((supplier.minOrderValue - total) * 100) / 100);
  const gapToFreeFreight = supplier.freeFreightOver === null ? null : Math.max(0, Math.round((supplier.freeFreightOver - total) * 100) / 100);
  const notes = [`${plural(lines.length, "line")}, total ${money(total)}`];
  notes.push(gapToMinOrder > 0 ? `${money(gapToMinOrder)} under the ${money(supplier.minOrderValue)} minimum order` : "meets the minimum order");
  if (gapToFreeFreight === null) notes.push("never ships free");
  else notes.push(gapToFreeFreight > 0 ? `${money(gapToFreeFreight)} short of free freight` : "ships free");
  return { supplier, lines, total, gapToMinOrder, gapToFreeFreight, reason: notes.join(", ") };
}

// The whole review: lines grouped by supplier (largest total first), the
// ones that can't be drafted, and the suggested reorder points.
export function reviewReorders(products: ReorderFacts[]): ReorderReview {
  const groups = new Map<number, { supplier: SupplierTerms; lines: ReorderLine[] }>();
  const noSupplierSet: ReorderLine[] = [];
  const suggestedReorderPoints: SuggestedReorderPoint[] = [];
  for (const f of products) {
    const suggestion = suggestReorderPoint(f);
    if (suggestion) suggestedReorderPoints.push(suggestion);
    if (!needsReorder(f)) continue;
    const line = reorderLine(f);
    if (!f.supplier) {
      noSupplierSet.push(line);
      continue;
    }
    const group = groups.get(f.supplier.supplierId) ?? { supplier: f.supplier, lines: [] };
    group.lines.push(line);
    groups.set(f.supplier.supplierId, group);
  }
  const bySupplier = [...groups.values()]
    .map((g) => supplierGroup(g.supplier, g.lines.sort((a, b) => a.sku.localeCompare(b.sku))))
    .sort((a, b) => b.total - a.total || a.supplier.name.localeCompare(b.supplier.name));
  return { bySupplier, noSupplierSet, suggestedReorderPoints };
}

// -------------------------------------------------------------- adjustments

export const ADJUST_REASONS = ["damaged", "lost", "found", "returned_to_supplier", "other"] as const;
export type AdjustReason = (typeof ADJUST_REASONS)[number];

export interface AdjustLimits {
  adjustLimitValue: number;
  adjustLimitPct: number;
  adjustLimitUnits: number;
}

export type Decision = { ok: true; reason: string } | { ok: false; reason: string };

// Does the reason fit the direction? Damaged, lost and returned stock goes
// out; found stock comes in; "other" goes either way but needs a note.
export function checkAdjustReason(qty: number, reason: AdjustReason, note?: string): Decision {
  if (qty === 0) return { ok: false, reason: "An adjustment of 0 changes nothing: give the number of units to add (+) or take off (-)." };
  if ((reason === "damaged" || reason === "lost" || reason === "returned_to_supplier") && qty > 0) {
    return { ok: false, reason: `"${reason}" takes stock off the shelf, so qty must be negative (for example -2).` };
  }
  if (reason === "found" && qty < 0) return { ok: false, reason: `"found" adds stock, so qty must be positive (for example 3).` };
  if (reason === "other" && !note?.trim()) return { ok: false, reason: `"other" needs a note saying what happened.` };
  return { ok: true, reason: "the reason fits the change" };
}

// A manual change may never take the shelf below zero (SPEC.md 3.1); only a
// till sale from the import may.
export function checkNotBelowZero(onHand: number, qty: number): Decision {
  return onHand + qty < 0
    ? { ok: false, reason: `Only ${onHand} on hand, so taking off ${-qty} would leave ${onHand + qty}. A manual change can't go below zero: count the shelf instead.` }
    : { ok: true, reason: `${onHand} on hand becomes ${onHand + qty}` };
}

// May a member make this change alone? Within the company's limits on BOTH
// value and size: |value| <= adjust_limit_value AND |qty| <= the larger of
// adjust_limit_pct% of on hand and adjust_limit_units. Otherwise an admin
// must confirm it. (For a count, qty is the difference the count records.)
//
// Review round 3: the limit is on what ONE person changes on ONE product in a
// rolling 24 hours, not one call: `recent` is that person's own manual
// changes to it in the window (units = the sum of their sizes, net = their
// signed sum). They add to this change, and the size limit is measured
// against the shelf as it was before them (on hand minus their net), so a
// shelf can't be written off in small slices.
export const ADJUST_WINDOW_HOURS = 24;
export function staffMayAdjust(input: { qty: number; unitCost: number | null; onHand: number; limits: AdjustLimits; recent?: { units: number; net: number } }): Decision {
  const { qty, limits } = input;
  const recent = input.recent ?? { units: 0, net: 0 };
  const onHand = input.onHand - recent.net;
  const units = Math.abs(qty) + recent.units;
  const value = Math.round(units * (input.unitCost ?? 0) * 100) / 100;
  const sizeLimit = Math.max((Math.max(0, onHand) * limits.adjustLimitPct) / 100, limits.adjustLimitUnits);
  const tooValuable = value > limits.adjustLimitValue;
  const tooBig = units > sizeLimit;
  const sizeText = `${units} units against a limit of ${formatUnits(sizeLimit)} (the larger of ${limits.adjustLimitPct}% of ${Math.max(0, onHand)} on hand and ${limits.adjustLimitUnits} units)`;
  const valueText = `worth ${money(value)} against a limit of ${money(limits.adjustLimitValue)}`;
  const window = recent.units ? ` (with your other changes to it in the last ${ADJUST_WINDOW_HOURS} hours: ${recent.units} units)` : "";
  if (!tooValuable && !tooBig) return { ok: true, reason: `within staff limits${window}: ${sizeText}, ${valueText}` };
  const over = [tooBig && sizeText, tooValuable && valueText].filter(Boolean).join("; ");
  return { ok: false, reason: `Over the staff limit${window}, so an admin must confirm it: ${over}.` };
}

const formatUnits = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

// Stock value (SPEC.md 3.5): on hand x the preferred supplier's current unit
// cost. Not FIFO or average cost: a known v1 limit. Negative shelves count 0.
export function stockValue(onHand: number, unitCost: number | null): number {
  return unitCost === null ? 0 : Math.round(Math.max(0, onHand) * unitCost * 100) / 100;
}
