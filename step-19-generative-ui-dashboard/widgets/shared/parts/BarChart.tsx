// Part: chart. Bars drawn with plain HTML and CSS (no chart library, so the
// page stays small and wears the host's colours).
//   columns: time left to right (months)
//   ranked:  biggest first, the label on its own line (products, customers, cities)
// Projected bars are hatched and labelled, so a projection never passes for
// recorded sales. When `onSelect` is given, each bar is a button (drill-down).
// A hidden table carries the same numbers for screen readers.
import type { ChartBar } from "../dashboard-types";
import { compact, monthLabel, pkr } from "../format";

type Props = {
  caption: string;
  layout: "columns" | "ranked";
  bars: ChartBar[];
  onSelect?: (bar: ChartBar) => void;
};

const projectedStyle = {
  backgroundImage: "repeating-linear-gradient(45deg, var(--primary) 0 3px, transparent 3px 6px)",
  border: "1px dashed var(--primary)",
};

export function BarChart({ caption, layout, bars, onSelect }: Props) {
  const max = Math.max(...bars.map((b) => b.value), 1);
  const tip = (b: ChartBar) => `${b.label}: ${pkr.format(b.value)} PKR${b.projected ? " (projection)" : ""}${onSelect && !b.projected ? " · click for orders" : ""}`;
  const clickable = (b: ChartBar) => !!onSelect && !b.projected;

  return (
    <figure className="m-0">
      <figcaption className="mb-2 text-muted-foreground">
        {caption}
        {bars.some((b) => b.projected) && <span className="ml-2 text-xs">(hatched = projection)</span>}
      </figcaption>
      {layout === "columns" ? (
        <div className="flex h-44 gap-1" aria-hidden="true">
          {bars.map((b, i) => {
            const m = monthLabel(b.label, i === 0);
            const Tag = clickable(b) ? "button" : "div";
            return (
              <Tag
                key={b.key}
                type={clickable(b) ? "button" : undefined}
                onClick={clickable(b) ? () => onSelect!(b) : undefined}
                tabIndex={-1}
                className={`flex h-full flex-1 flex-col items-center p-0 ${clickable(b) ? "cursor-pointer hover:opacity-80" : ""}`}
                title={tip(b)}
              >
                {/* The bar's own area, so 100% means the tallest bar, not bar plus labels. */}
                <div className="flex w-full flex-1 items-end">
                  <div className="w-full rounded-t-sm bg-primary" style={{ height: `${(b.value / max) * 100}%`, ...(b.projected ? { ...projectedStyle, backgroundColor: "transparent" } : {}) }} />
                </div>
                <div className="mt-1 text-xs text-muted-foreground">{m.name}</div>
                <div className="h-4 text-xs text-muted-foreground">{m.year}</div>
              </Tag>
            );
          })}
        </div>
      ) : (
        <div className="space-y-1.5" aria-hidden="true">
          {bars.map((b) => {
            const Tag = clickable(b) ? "button" : "div";
            return (
              <Tag
                key={b.key}
                type={clickable(b) ? "button" : undefined}
                onClick={clickable(b) ? () => onSelect!(b) : undefined}
                tabIndex={-1}
                className={`block w-full text-left ${clickable(b) ? "cursor-pointer hover:opacity-80" : ""}`}
                title={tip(b)}
              >
                <div className="flex justify-between gap-2 text-xs">
                  <span className="truncate">{b.label}</span>
                  <span className="tabular-nums text-muted-foreground">{compact.format(b.value)}</span>
                </div>
                <div className="h-2 rounded-sm bg-muted">
                  <div className="h-2 rounded-sm bg-primary" style={{ width: `${(b.value / max) * 100}%` }} />
                </div>
              </Tag>
            );
          })}
        </div>
      )}
      {/* The same numbers for screen readers, which can't see the bars; with
          drill-down, the buttons live here so keyboards can reach them too. */}
      <table className="sr-only">
        <caption>{caption}</caption>
        <tbody>
          {bars.map((b) => (
            <tr key={b.key}>
              <td>
                {clickable(b) ? (
                  <button type="button" onClick={() => onSelect!(b)}>
                    {b.label}
                  </button>
                ) : (
                  b.label
                )}
              </td>
              <td>
                {pkr.format(b.value)}
                {b.projected ? " (projection)" : ""}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
