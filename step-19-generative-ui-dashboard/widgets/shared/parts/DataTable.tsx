// Part: table. Columns say what kind of value they hold, so money is
// right-aligned and formatted the same everywhere. Click a header to sort
// (numbers start biggest first). `footer` is for paging (Load more).
import { useMemo, useState, type ReactNode } from "react";
import type { Column, Row } from "../dashboard-types";
import { formatValue } from "../format";

type Props = { caption: string; columns: Column[]; rows: Row[]; rowKey: (row: Row, i: number) => string; footer?: ReactNode };

const numeric = (c: Column) => c.kind === "pkr" || c.kind === "count";

export function DataTable({ caption, columns, rows, rowKey, footer }: Props) {
  const [sort, setSort] = useState<{ key: string; desc: boolean } | null>(null);

  const sorted = useMemo(() => {
    if (!sort) return rows; // the server's order
    const dir = sort.desc ? -1 : 1;
    return [...rows].sort((a, b) => {
      const x = a[sort.key] ?? "";
      const y = b[sort.key] ?? "";
      return x < y ? -dir : x > y ? dir : 0;
    });
  }, [rows, sort]);

  return (
    <div>
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full border-collapse text-left tabular-nums">
          <caption className="px-3 py-2 text-left text-muted-foreground">{caption}</caption>
          <thead className="bg-muted">
            <tr>
              {columns.map((c) => {
                const active = sort?.key === c.key;
                return (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={active ? (sort!.desc ? "descending" : "ascending") : "none"}
                    className={`px-3 py-2 font-medium whitespace-nowrap ${numeric(c) ? "text-right" : ""}`}
                  >
                    <button type="button" className="cursor-pointer hover:underline" onClick={() => setSort({ key: c.key, desc: active ? !sort!.desc : numeric(c) })}>
                      {c.label}
                      {active ? (sort!.desc ? " ↓" : " ↑") : ""}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row, i) => (
              <tr key={rowKey(row, i)} className="border-t">
                {columns.map((c, j) => (
                  <td key={c.key} className={`px-3 py-1.5 ${numeric(c) ? "text-right" : ""} ${j === 0 ? "font-medium whitespace-nowrap" : ""} ${c.kind === "date" ? "whitespace-nowrap" : ""}`}>
                    {formatValue(row[c.key], c.kind)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {footer}
    </div>
  );
}
