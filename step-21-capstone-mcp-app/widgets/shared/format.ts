// Small helpers the widgets share.
import type { ToolResult } from "./useStockroomWidget";

// Amounts in the company's currency, two decimals (the tools send numbers;
// the currency code travels with them where it matters).
export const money = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const count = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

// The tool's own words: on an error, or from a server too old to send
// structuredContent, the widget shows what the model was told.
export function textOf(result: ToolResult): string {
  return result.content?.find((c) => c.type === "text")?.text ?? "Something went wrong.";
}

