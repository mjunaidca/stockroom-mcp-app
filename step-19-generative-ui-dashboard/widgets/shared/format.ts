// Small helpers the widgets share.
import type { ToolResult } from "./useStockroomWidget";

// Amounts are PKR with no decimals, as the tools' text shows them.
export const pkr = new Intl.NumberFormat("en-PK", { maximumFractionDigits: 0 });

// Big numbers for chart axes and tiles: 1.2M, 340K.
export const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

// The tool's own words: on an error, or from a server too old to send
// structuredContent, the widget shows what the model was told.
export function textOf(result: ToolResult): string {
  return result.content?.find((c) => c.type === "text")?.text ?? "Something went wrong.";
}

// One cell or figure, by what kind of value it is (Step 19 parts).
export function formatValue(value: string | number | null | undefined, kind: "pkr" | "count" | "text" | "date"): string {
  if (value === null || value === undefined || value === "") return "–";
  if (kind === "pkr" || kind === "count") return pkr.format(Number(value));
  return String(value);
}

// "2026-03" as "Mar", with the year under January and under the first column,
// so a year of columns reads Dec 2025, Jan 2026, Feb, Mar, ...
const monthName = new Intl.DateTimeFormat("en", { month: "short", timeZone: "UTC" });
export function monthLabel(month: string, first: boolean): { name: string; year: string | null } {
  if (!/^\d{4}-\d{2}$/.test(month)) return { name: month, year: null };
  const date = new Date(`${month}-01T00:00:00Z`);
  return { name: monthName.format(date), year: first || month.endsWith("-01") ? month.slice(0, 4) : null };
}
