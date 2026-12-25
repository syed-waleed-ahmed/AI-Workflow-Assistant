import { formatNumber, isNumeric } from "@/lib/format";

/** Tooltips take at most about 60% of a chart, so they always fit beside the pointer. */
function tooltipWidth(chartWidth: number): number {
  return Math.round(Math.min(256, Math.max(150, chartWidth * 0.6)));
}

interface TooltipEntry {
  name?: unknown;
  value?: unknown;
  color?: string;
  dataKey?: unknown;
}

/** Tooltip showing full-precision values; names and numbers stay in text colours. */
export function ChartTooltip({
  active,
  payload,
  label,
  chartWidth,
}: {
  active?: boolean;
  payload?: readonly TooltipEntry[];
  label?: unknown;
  chartWidth: number;
}) {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div
      className="rounded-md border border-border bg-popover px-3 py-2 text-xs shadow-md"
      style={{ maxWidth: tooltipWidth(chartWidth) }}
    >
      {label !== undefined && label !== "" ? (
        <p className="mb-1 font-medium wrap-break-word text-foreground">{String(label)}</p>
      ) : null}
      <ul className="space-y-0.5">
        {payload.map((entry, index) => (
          <li
            key={`${String(entry.dataKey ?? entry.name)}-${index}`}
            className="flex items-center gap-2"
          >
            <span
              aria-hidden="true"
              className="size-2 shrink-0 rounded-[2px]"
              style={{ background: entry.color ?? "var(--chart-1)" }}
            />
            <span className="min-w-0 truncate text-muted-foreground">
              {String(entry.name ?? "")}
            </span>
            <span className="tabular ml-auto pl-3 font-medium text-foreground">
              {isNumeric(entry.value) ? formatNumber(entry.value) : String(entry.value ?? "—")}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
