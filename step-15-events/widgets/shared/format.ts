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
