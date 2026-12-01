// Part: KPI cards. A row of headline figures, each with its change against the
// comparison period when the server sent one.
import type { KpiItem } from "../dashboard-types";
import { compact, pkr } from "../format";

function change(item: KpiItem): { text: string; tone: string } | null {
  if (item.previous === undefined || item.previous === null) return null;
  if (item.previous === 0) return { text: "new vs before", tone: "text-muted-foreground" };
  const pct = ((item.value - item.previous) / item.previous) * 100;
  const sign = pct > 0 ? "▲" : pct < 0 ? "▼" : "•";
  return { text: `${sign} ${Math.abs(pct).toFixed(1)}% vs before`, tone: pct >= 0 ? "text-success" : "text-danger" };
}

export function Kpi({ items }: { items: KpiItem[] }) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(8.5rem,1fr))] gap-2">
      {items.map((item) => {
        const c = change(item);
        return (
          <div key={item.label} className="rounded-md border px-3 py-2">
            <div className="text-muted-foreground">{item.label}</div>
            <div className="text-lg font-semibold tabular-nums" title={pkr.format(item.value)}>
              {item.kind === "pkr" ? compact.format(item.value) : pkr.format(item.value)}
            </div>
            {c && <div className={`text-xs ${c.tone}`}>{c.text}</div>}
            {item.hint && <div className="text-xs text-muted-foreground">{item.hint}</div>}
          </div>
        );
      })}
    </div>
  );
}
