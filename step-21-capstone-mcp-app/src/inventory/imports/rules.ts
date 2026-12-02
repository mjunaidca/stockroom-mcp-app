// Step 21: the import rules (SPEC.md 7.1), as pure functions: read a CSV,
// check its header for the kind of import, check each row, and say in words
// what is wrong with any row that fails. No database and no queue here: the
// import tool runs these before anything is queued, and the consumer runs
// them again on each batch (a message is data from the past, never trusted).
//
//   sales       date, sku, qty, reference        -> one "sold" movement per
//                                                   (reference, sku), duplicates summed
//   count       sku, counted_qty                 -> a "counted" difference
//   price_list  supplier, supplier_sku, sku, name, unit_cost, pack_size
//                                                -> upsert supplier_items
//
// Formula cells are refused: a cell starting with = + - @ that is not a plain
// number. A CSV we write back out (a failed-rows report) and the person opens
// in Excel or Sheets must never run a formula someone planted in a supplier
// price list (OWASP "CSV injection").
import { z } from "zod";
import { plainLine } from "../../platform/untrusted";

export const IMPORT_KINDS = ["sales", "count", "price_list"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

export const COLUMNS: Record<ImportKind, readonly string[]> = {
  sales: ["date", "sku", "qty", "reference"],
  count: ["sku", "counted_qty"],
  price_list: ["supplier", "supplier_sku", "sku", "name", "unit_cost", "pack_size"],
};

// Columns a file MAY have. A till that exports its own line number (`line`)
// lets a re-exported line be told apart from a second line on the same
// receipt (review round 3).
export const OPTIONAL_COLUMNS: Record<ImportKind, readonly string[]> = { sales: ["line"], count: [], price_list: [] };

export const MAX_ROWS = 5000;

// ------------------------------------------------------------------- CSV

export type CsvParse = { ok: true; header: string[]; rows: string[][] } | { ok: false; reason: string };

// RFC 4180: comma-separated, a field in double quotes may hold commas, line
// breaks and doubled quotes (""). Blank lines are skipped. Small on purpose:
// imports are at most a few thousand rows.
export function parseCsv(text: string): CsvParse {
  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let quoted = false;
  let i = 0;
  const src = text.replace(/^﻿/, ""); // a byte-order mark from Excel
  const endRecord = () => {
    record.push(field);
    if (!(record.length === 1 && record[0]!.trim() === "")) records.push(record);
    record = [];
    field = "";
  };
  while (i < src.length) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i += 2;
        continue;
      }
      if (c === '"') {
        quoted = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"' && field === "") {
      quoted = true;
    } else if (c === ",") {
      record.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      endRecord();
    } else {
      field += c;
    }
    i++;
  }
  if (quoted) return { ok: false, reason: "The file ends inside a quoted field: a closing \" is missing." };
  if (field !== "" || record.length) endRecord();
  if (records.length === 0) return { ok: false, reason: "The file is empty." };
  const [header, ...rows] = records;
  return { ok: true, header: header!.map((h) => h.trim().toLowerCase()), rows };
}

// ---------------------------------------------------------------- header

export type HeaderCheck = { ok: true; index: Record<string, number>; ignored: string[] } | { ok: false; reason: string };

// Columns by name, in any order; extra columns are ignored (and named, so the
// person knows), a missing or repeated one is an error.
export function checkHeader(kind: ImportKind, header: string[]): HeaderCheck {
  const needed = COLUMNS[kind];
  const repeated = header.filter((h, i) => h !== "" && header.indexOf(h) !== i);
  if (repeated.length) return { ok: false, reason: `The column ${JSON.stringify(repeated[0])} appears twice in the header.` };
  const missing = needed.filter((c) => !header.includes(c));
  if (missing.length) {
    return { ok: false, reason: `A ${kind.replace("_", " ")} file needs the columns ${needed.join(", ")}; missing: ${missing.join(", ")}. The first line must be the header.` };
  }
  const optional = OPTIONAL_COLUMNS[kind].filter((c) => header.includes(c));
  const index = Object.fromEntries([...needed, ...optional].map((c) => [c, header.indexOf(c)]));
  return { ok: true, index, ignored: header.filter((h) => h !== "" && !needed.includes(h) && !OPTIONAL_COLUMNS[kind].includes(h)) };
}

// ------------------------------------------------------------------ cells

const PLAIN_NUMBER = /^[+-]?\d+(\.\d+)?$/;

// A cell a spreadsheet would run as a formula: = + - @ first, and not a plain
// number such as -5 or +3.
export function isFormulaCell(value: string): boolean {
  const v = value.trimStart();
  return /^[=+\-@]/.test(v) && !PLAIN_NUMBER.test(v.trim());
}

const SKU = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/;
const realDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

const sku = z.string().regex(SKU, "is not a valid SKU (letters, digits and . _ / -, up to 40)");
const wholeUnits = (min: number) =>
  z
    .string()
    .regex(/^\d+$/, "must be a whole number")
    .transform(Number)
    .refine((n) => n >= min && n <= 1_000_000, `must be between ${min} and 1,000,000`);
const money = z
  .string()
  .regex(/^\d+(\.\d{1,2})?$/, "must be an amount such as 12.50")
  .transform(Number)
  .refine((n) => n <= 1_000_000, "is too large");

const ROW_SCHEMAS = {
  sales: z.object({
    date: z.string().refine(realDate, "must be a real date as YYYY-MM-DD"),
    sku,
    qty: wholeUnits(1),
    reference: z.string().min(1, "is empty").max(60, "is longer than 60 characters"),
    line: z
      .string()
      .regex(/^[1-9]\d{0,5}$/, "must be the till's line number, a whole number from 1")
      .transform(Number)
      .optional(),
  }),
  count: z.object({ sku, counted_qty: wholeUnits(0) }),
  // Names become text the model reads (check_stock, review_reorders), so they
  // follow the same one-plain-line rule as every name a person types.
  price_list: z.object({
    supplier: plainLine(120),
    supplier_sku: z.string().max(40, "is longer than 40 characters"),
    sku,
    name: plainLine(120),
    unit_cost: money,
    pack_size: wholeUnits(1),
  }),
} as const;

export type SalesRow = z.infer<typeof ROW_SCHEMAS.sales>;
export type CountRow = z.infer<typeof ROW_SCHEMAS.count>;
export type PriceListRow = z.infer<typeof ROW_SCHEMAS.price_list>;
type RowOf<K extends ImportKind> = z.infer<(typeof ROW_SCHEMAS)[K]>;

// line = the line in the file (the header is line 1, the first data row 2),
// so the person can find it in their spreadsheet.
export type RowCheck<K extends ImportKind> = { line: number; ok: true; row: RowOf<K> } | { line: number; ok: false; reason: string };

export function checkRow<K extends ImportKind>(kind: K, cells: string[], index: Record<string, number>, line: number): RowCheck<K> {
  const raw: Record<string, string> = {};
  for (const column of [...COLUMNS[kind], ...OPTIONAL_COLUMNS[kind].filter((c) => index[c] !== undefined)]) {
    const value = (cells[index[column]!] ?? "").trim();
    if (isFormulaCell(value)) {
      return { line, ok: false, reason: `Line ${line}: the ${column} cell starts like a spreadsheet formula (${JSON.stringify(value.slice(0, 20))}); formulas are refused.` };
    }
    raw[column] = value;
  }
  const parsed = ROW_SCHEMAS[kind].safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return { line, ok: false, reason: `Line ${line}: ${String(issue.path[0] ?? "row")} ${issue.message}.` };
  }
  return { line, ok: true, row: parsed.data as RowOf<K> };
}

export interface FileCheck<K extends ImportKind> {
  ok: boolean;
  // Why the whole file was refused (bad header, too many rows); null if it wasn't.
  reason: string | null;
  good: { line: number; row: RowOf<K> }[];
  bad: { line: number; reason: string }[];
  ignoredColumns: string[];
}

// The whole file, for one kind: a bad header or too many rows refuses the
// file; a bad row is reported and the good rows still go ahead.
export function checkFile<K extends ImportKind>(kind: K, text: string, maxRows = MAX_ROWS): FileCheck<K> {
  const refused = (reason: string): FileCheck<K> => ({ ok: false, reason, good: [], bad: [], ignoredColumns: [] });
  const csv = parseCsv(text);
  if (!csv.ok) return refused(csv.reason);
  const header = checkHeader(kind, csv.header);
  if (!header.ok) return refused(header.reason);
  if (csv.rows.length === 0) return refused("The file has a header but no rows.");
  if (csv.rows.length > maxRows) return refused(`The file has ${csv.rows.length} rows; the most one import takes is ${maxRows}. Split it into smaller files.`);
  const good: { line: number; row: RowOf<K> }[] = [];
  const bad: { line: number; reason: string }[] = [];
  csv.rows.forEach((cells, i) => {
    const r = checkRow(kind, cells, header.index, i + 2);
    if (r.ok) good.push({ line: r.line, row: r.row });
    else bad.push({ line: r.line, reason: r.reason });
  });
  return { ok: true, reason: null, good, bad, ignoredColumns: header.ignored };
}

// ------------------------------------------------------------ sales rows

export interface SaleToRecord {
  reference: string;
  sku: string;
  qty: number;
  // The last date seen for this (reference, sku); dates are informational,
  // the movement's own time is when it is recorded.
  date: string;
  lines: number[];
}

// A till line exported twice in the same file is ONE sale, not two (review
// round 3: summing doubled it). With the till's `line` column, a repeat is
// the same (reference, line); without it, the same (date, reference, sku,
// qty), so two identical lines on one receipt count once (add the `line`
// column to keep both). Repeats are reported, never silently dropped.
export function dropRepeatedTillLines(rows: { line: number; row: SalesRow }[]): { kept: { line: number; row: SalesRow }[]; repeats: { line: number; of: number }[] } {
  const firstAt = new Map<string, number>();
  const kept: { line: number; row: SalesRow }[] = [];
  const repeats: { line: number; of: number }[] = [];
  for (const r of rows) {
    const key = r.row.line !== undefined ? `${r.row.reference}\u0000#${r.row.line}` : `${r.row.date}\u0000${r.row.reference}\u0000${r.row.sku.toLowerCase()}\u0000${r.row.qty}`;
    const first = firstAt.get(key);
    if (first !== undefined) repeats.push({ line: r.line, of: first });
    else {
      firstAt.set(key, r.line);
      kept.push(r);
    }
  }
  return { kept, repeats };
}

// One sold movement per (reference, sku): one receipt that lists an item on
// two lines is summed into one, and that one is what the database's "once"
// index keeps from being recorded twice.
export function sumSales(rows: { line: number; row: SalesRow }[]): SaleToRecord[] {
  const byKey = new Map<string, SaleToRecord>();
  for (const { line, row } of rows) {
    // SKUs are matched without regard to letter case; the first spelling is kept.
    const key = `${row.reference}\u0000${row.sku.toLowerCase()}`;
    const seen = byKey.get(key);
    if (seen) {
      seen.qty += row.qty;
      seen.lines.push(line);
      if (row.date > seen.date) seen.date = row.date;
    } else {
      byKey.set(key, { reference: row.reference, sku: row.sku, qty: row.qty, date: row.date, lines: [line] });
    }
  }
  return [...byKey.values()];
}

// The movement's source_ref for one summed sale: unique per company, per
// till reference and SKU (stock_movements_once covers the product too).
export const saleSourceRef = (reference: string) => `till:${reference}`.slice(0, 80);
