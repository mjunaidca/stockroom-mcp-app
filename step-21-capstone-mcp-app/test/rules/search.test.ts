// The words people use for products (src/inventory/search.ts), found on
// production: "half inch pex elbow" found nothing.
import { describe, expect, it } from "vitest";
import { matches, searchTerms, singular } from "../../src/inventory/search";

const elbow = { sku: "PEX-ELB-050", name: 'PEX elbow 1/2"' };
const elbow34 = { sku: "PEX-ELB-075", name: 'PEX elbow 3/4"' };
const copper = { sku: "CU-ELB-050", name: 'Copper elbow 90 1/2"' };
const valve = { sku: "BV-050", name: 'Ball valve full port 1/2"' };

describe("sizes, plurals, filler and order", () => {
  it.each([
    "half inch pex elbow",
    "How many half inch PEX elbows",
    "how many half inch PEX elbows do we have?",
    "half-inch pex elbows",
    "1/2 inch pex elbow",
    "1/2in pex elbow",
    '1/2" PEX elbow',
    "½ pex elbow",
    "pex elbow 1/2",
    "elbows pex half inch",
  ])("%s finds the 1/2 inch PEX elbow and not the 3/4 one", (q) => {
    const terms = searchTerms(q);
    expect(matches(terms, elbow), JSON.stringify(terms)).toBe(true);
    expect(matches(terms, elbow34)).toBe(false);
  });

  it("three quarter means 3/4", () => {
    expect(matches(searchTerms("three quarter inch pex elbows"), elbow34)).toBe(true);
    expect(matches(searchTerms("3/4 inch pex elbow"), elbow34)).toBe(true);
    expect(matches(searchTerms("three-quarter pex elbow"), elbow)).toBe(false);
  });

  it("every remaining word must still match: copper isn't PEX", () => {
    expect(matches(searchTerms("half inch copper elbow"), copper)).toBe(true);
    expect(matches(searchTerms("half inch copper elbow"), elbow)).toBe(false);
    expect(matches(searchTerms("Do we have any half inch ball valves in?"), valve)).toBe(true);
  });

  it("filler alone finds nothing (no term matches everything)", () => {
    expect(searchTerms("how many do we have")).toEqual([]);
    expect(matches([], elbow)).toBe(false);
  });

  it("plurals lose their s; short words, SKUs and -ss words stay", () => {
    expect(["elbows", "valves", "boxes", "supplies", "pex", "brass", "ELB-050"].map((w) => singular(w.toLowerCase()))).toEqual(["elbow", "valve", "box", "supply", "pex", "brass", "elb-050"]);
  });
});
