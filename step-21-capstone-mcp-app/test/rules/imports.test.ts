// Step 21: the import rules (src/inventory/imports/rules.ts), no database.
import { describe, expect, it } from "vitest";
import { checkFile, checkHeader, isFormulaCell, parseCsv, saleSourceRef, sumSales } from "../../src/inventory/imports/rules";

describe("reading CSV", () => {
  it("handles quotes, commas and line breaks inside quotes, CRLF, a BOM and blank lines", () => {
    const csv = '﻿sku,name\r\nPEX-1,"Elbow, 1/2"""\r\n\r\nPEX-2,"two\nlines"\n';
    const r = parseCsv(csv);
    expect(r).toEqual({ ok: true, header: ["sku", "name"], rows: [["PEX-1", 'Elbow, 1/2"'], ["PEX-2", "two\nlines"]] });
  });

  it("refuses an unclosed quote and an empty file", () => {
    expect(parseCsv('sku\n"PEX-1')).toEqual({ ok: false, reason: 'The file ends inside a quoted field: a closing " is missing.' });
    expect(parseCsv("\n\n").ok).toBe(false);
  });
});

describe("headers", () => {
  it("columns by name in any order, letter case ignored, extras ignored and named", () => {
    const r = parseCsv("Reference,QTY,Date,SKU,Till\nx,1,2026-12-01,A,3");
    if (!r.ok) throw new Error("parse");
    const h = checkHeader("sales", r.header);
    expect(h).toEqual({ ok: true, index: { date: 2, sku: 3, qty: 1, reference: 0 }, ignored: ["till"] });
  });

  it("a missing column says which, and what the file needs", () => {
    expect(checkHeader("count", ["sku"])).toEqual({ ok: false, reason: "A count file needs the columns sku, counted_qty; missing: counted_qty. The first line must be the header." });
  });

  it("a repeated column is refused", () => {
    expect(checkHeader("count", ["sku", "sku", "counted_qty"]).ok).toBe(false);
  });
});

describe("formula cells (CSV injection)", () => {
  it("= + - @ first, and not a plain number, is a formula", () => {
    for (const v of ["=1+1", '=HYPERLINK("http://evil","x")', "+cmd|' /C calc'!A0", "-2+3", "@SUM(A1)", "  =A1"]) expect(isFormulaCell(v), v).toBe(true);
    for (const v of ["-5", "+3", "12.50", "PEX-1", "Elbow - 1/2", "", "a=b"]) expect(isFormulaCell(v), v).toBe(false);
  });

  it("a row with a formula in any column is refused with its line and column", () => {
    const f = checkFile("price_list", 'supplier,supplier_sku,sku,name,unit_cost,pack_size\nSummit,S-1,PEX-1,"=HYPERLINK(""http://x"")",0.85,25');
    expect(f.good).toEqual([]);
    expect(f.bad).toEqual([{ line: 2, reason: 'Line 2: the name cell starts like a spreadsheet formula ("=HYPERLINK(\\"http://x"); formulas are refused.' }]);
  });
});

describe("rows, per kind", () => {
  it("sales: a real date, a SKU, a whole positive qty, a reference", () => {
    const f = checkFile("sales", ["date,sku,qty,reference", "2026-12-01,PEX-1,3,till-14", "2026-02-31,PEX-1,1,t", "2026-12-01,PEX 1,1,t", "2026-12-01,PEX-1,0,t", "2026-12-01,PEX-1,1.5,t", "2026-12-01,PEX-1,2,"].join("\n"));
    expect(f.ok).toBe(true);
    expect(f.good).toEqual([{ line: 2, row: { date: "2026-12-01", sku: "PEX-1", qty: 3, reference: "till-14" } }]);
    expect(f.bad.map((b) => b.reason)).toEqual([
      "Line 3: date must be a real date as YYYY-MM-DD.",
      "Line 4: sku is not a valid SKU (letters, digits and . _ / -, up to 40).",
      "Line 5: qty must be between 1 and 1,000,000.",
      "Line 6: qty must be a whole number.",
      "Line 7: reference is empty.",
    ]);
  });

  it("count: counted_qty may be 0, never negative", () => {
    const f = checkFile("count", "sku,counted_qty\nA,0\nB,12\nC,-1");
    expect(f.good.map((g) => g.row)).toEqual([{ sku: "A", counted_qty: 0 }, { sku: "B", counted_qty: 12 }]);
    // "-1" is a plain number, not a formula, so it reaches the number check.
    expect(f.bad).toEqual([{ line: 4, reason: "Line 4: counted_qty must be a whole number." }]);
  });

  it("price list: an amount with at most two decimals, a pack of at least 1, supplier_sku may be blank", () => {
    const f = checkFile("price_list", ["supplier,supplier_sku,sku,name,unit_cost,pack_size", "Summit,,PEX-1,Elbow,0.85,25", "Summit,S2,PEX-2,Tee,1.234,25", "Summit,S3,PEX-3,Cap,1,0"].join("\n"));
    expect(f.good.map((g) => g.row)).toEqual([{ supplier: "Summit", supplier_sku: "", sku: "PEX-1", name: "Elbow", unit_cost: 0.85, pack_size: 25 }]);
    expect(f.bad.map((b) => b.line)).toEqual([3, 4]);
  });

  it("a bad header or too many rows refuses the whole file; good rows survive bad ones otherwise", () => {
    expect(checkFile("count", "sku,qty\nA,1")).toMatchObject({ ok: false, good: [], bad: [] });
    expect(checkFile("count", "sku,counted_qty")).toMatchObject({ ok: false, reason: "The file has a header but no rows." });
    const many = ["sku,counted_qty", ...Array.from({ length: 4 }, (_, i) => `A${i},1`)].join("\n");
    expect(checkFile("count", many, 3)).toMatchObject({ ok: false, reason: "The file has 4 rows; the most one import takes is 3. Split it into smaller files." });
  });
});

describe("sales rows are summed per (reference, sku)", () => {
  it("the same item twice on one receipt becomes one sale; letter case of the SKU doesn't split it", () => {
    const f = checkFile("sales", ["date,sku,qty,reference", "2026-12-01,PEX-1,2,R1", "2026-12-01,pex-1,3,R1", "2026-12-01,PEX-1,1,R2", "2026-12-02,PEX-2,4,R1"].join("\n"));
    expect(sumSales(f.good)).toEqual([
      { reference: "R1", sku: "PEX-1", qty: 5, date: "2026-12-01", lines: [2, 3] },
      { reference: "R2", sku: "PEX-1", qty: 1, date: "2026-12-01", lines: [4] },
      { reference: "R1", sku: "PEX-2", qty: 4, date: "2026-12-02", lines: [5] },
    ]);
  });

  it("the movement's source ref is per till reference, at most 80 characters", () => {
    expect(saleSourceRef("till-14")).toBe("till:till-14");
    expect(saleSourceRef("x".repeat(100))).toHaveLength(80);
  });
});

describe("till references stay whole in the ledger (Codex grade review, rejected with this proof)", () => {
  it("a reference is at most 60 characters, so till:<reference> never reaches the 80-character cut", () => {
    const longest = "R".repeat(60);
    expect(saleSourceRef(longest)).toBe(`till:${longest}`);
    expect(saleSourceRef(longest).length).toBeLessThanOrEqual(80);
    const file = checkFile("sales", `date,sku,qty,reference\n2026-12-01,PEX-ELB-050,1,${"R".repeat(61)}`, 200);
    expect(file.bad[0]?.reason).toMatch(/longer than 60 characters/);
  });
});
