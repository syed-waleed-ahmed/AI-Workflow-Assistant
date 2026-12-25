import type { Chart } from "@/lib/api/types";
import { formatNumber } from "@/lib/format";
import { buildHeatmap, heatColor, heatmapKey, truncateLabel } from "./chart-model";

/** A correlation matrix as a table whose cells are coloured by value, with a colour scale. */
export function Heatmap({ chart }: { chart: Chart }) {
  const { xs, ys, cells } = buildHeatmap(chart);
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto">
        <table className="border-separate border-spacing-0.5 text-xs">
          <thead>
            <tr>
              <td />
              {xs.map((x) => (
                <th
                  key={x}
                  scope="col"
                  title={x}
                  className="max-w-24 truncate px-1 pb-1 text-center align-bottom font-medium text-muted-foreground"
                >
                  {truncateLabel(x, 12)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ys.map((y) => (
              <tr key={y}>
                <th
                  scope="row"
                  title={y}
                  className="max-w-32 truncate pr-2 text-right font-medium whitespace-nowrap text-muted-foreground"
                >
                  {truncateLabel(y, 16)}
                </th>
                {xs.map((x) => {
                  const value = cells.get(heatmapKey(x, y)) ?? null;
                  return (
                    <td
                      key={x}
                      data-value={value ?? ""}
                      title={`${y} × ${x}: ${value === null ? "no value" : formatNumber(value)}`}
                      className="tabular h-9 min-w-12 rounded-sm px-1.5 text-center text-foreground"
                      style={{ background: heatColor(value) }}
                    >
                      {value === null ? "—" : value.toFixed(2)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex items-center gap-2 text-xs text-muted-foreground" aria-hidden="true">
        <span className="tabular">−1</span>
        <span
          className="h-2 w-40 max-w-full rounded-full"
          style={{
            background:
              "linear-gradient(to right, color-mix(in oklab, var(--heat-negative) 70%, var(--heat-neutral)), var(--heat-neutral), color-mix(in oklab, var(--heat-positive) 70%, var(--heat-neutral)))",
          }}
        />
        <span className="tabular">+1</span>
      </div>
    </div>
  );
}
