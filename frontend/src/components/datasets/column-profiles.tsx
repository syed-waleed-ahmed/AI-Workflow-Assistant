import type { ColumnProfile, Scalar } from "@/lib/api/types";
import {
  formatCell,
  formatInteger,
  formatPercent,
  formatReadable,
  humanize,
  isLabelColumn,
} from "@/lib/format";
import { KindBadge } from "./badges";

/** Whether the numbers of a column are names, such as years or ids. */
function holdsLabels(column: ColumnProfile): boolean {
  return column.kind === "identifier" || isLabelColumn(column.name);
}

function TopValues({ column, rowCount }: { column: ColumnProfile; rowCount: number }) {
  const label = holdsLabels(column);
  const values = (column.top_values ?? []).slice(0, 5);
  if (values.length === 0) return null;
  return (
    <div className="space-y-1.5">
      <p className="text-sm text-muted-foreground">Most frequent values</p>
      <ul className="grid max-w-2xl gap-x-8 gap-y-1.5 xl:grid-cols-2">
        {values.map((entry, index) => {
          const count = typeof entry["count"] === "number" ? entry["count"] : 0;
          const share = rowCount > 0 ? (count / rowCount) * 100 : 0;
          return (
            <li key={index} className="text-sm">
              <div className="flex items-baseline justify-between gap-3">
                <span
                  className="min-w-0 truncate"
                  title={formatCell(entry["value"] as Scalar | undefined, label)}
                >
                  {formatCell(entry["value"] as Scalar | undefined, label)}
                </span>
                <span className="tabular shrink-0 text-muted-foreground">
                  {formatInteger(count)} ({formatPercent(share)})
                </span>
              </div>
              <div className="mt-1 h-1 rounded-full bg-muted" aria-hidden="true">
                <div
                  className="h-full rounded-full bg-(--chart-1)"
                  style={{ width: `${Math.min(100, share)}%` }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Stats({ stats, label }: { stats: Record<string, Scalar>; label: boolean }) {
  const entries = Object.entries(stats).filter(([, value]) => value !== null);
  if (entries.length === 0) return null;
  return (
    <dl className="grid max-w-2xl grid-cols-2 gap-x-5 gap-y-1 text-sm sm:grid-cols-3 sm:gap-x-8">
      {entries.map(([key, value]) => (
        <div key={key} className="flex min-w-0 items-baseline justify-between gap-2">
          <dt className="truncate text-muted-foreground">{humanize(key)}</dt>
          <dd className="tabular min-w-0 truncate font-medium" title={formatCell(value, label)}>
            {typeof value === "number" && !label ? formatReadable(value) : formatCell(value, label)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** One line of the schedule: what the column is, how complete it is, and what it holds. */
function ColumnRow({ column, rowCount }: { column: ColumnProfile; rowCount: number }) {
  const label = holdsLabels(column);
  const samples = (column.sample_values ?? [])
    .slice(0, 4)
    .map((value) => formatCell(value as Scalar, label))
    .join(", ");
  const hasValues = Boolean(column.stats) || Boolean(column.top_values?.length);
  return (
    <li className="grid min-w-0 gap-x-8 gap-y-3 px-4 py-4 sm:px-5 lg:grid-cols-[minmax(0,13rem)_minmax(0,10rem)_minmax(0,1fr)]">
      <div className="flex min-w-0 items-start justify-between gap-3 lg:flex-col lg:justify-start lg:gap-1.5">
        <div className="min-w-0">
          <h3 className="truncate text-[15px] leading-6 font-semibold" title={column.name}>
            {column.name}
          </h3>
          <p className="font-mono text-xs leading-5 text-muted-foreground">{column.dtype}</p>
        </div>
        <KindBadge kind={column.kind} />
      </div>

      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:max-w-80 lg:grid-cols-1 lg:content-start">
        <div className="flex items-baseline justify-between gap-2">
          <dt className="text-muted-foreground">Missing</dt>
          <dd className="tabular font-medium">
            {formatPercent(column.missing_pct)}
            <span className="font-normal text-muted-foreground">
              {" "}
              ({formatInteger(column.missing)})
            </span>
          </dd>
        </div>
        <div className="flex items-baseline justify-between gap-2">
          <dt className="text-muted-foreground">Unique</dt>
          <dd className="tabular font-medium">{formatInteger(column.unique)}</dd>
        </div>
      </dl>

      <div className="min-w-0 space-y-3">
        {column.stats ? (
          <Stats stats={column.stats as Record<string, Scalar>} label={label} />
        ) : null}
        <TopValues column={column} rowCount={rowCount} />
        {!column.top_values?.length && samples ? (
          <div className="space-y-0.5">
            <p className="text-sm text-muted-foreground">Sample values</p>
            <p className="truncate text-sm" title={samples}>
              {samples}
            </p>
          </div>
        ) : null}
        {!hasValues && !samples ? (
          <p className="text-sm text-muted-foreground">No values to profile.</p>
        ) : null}
      </div>
    </li>
  );
}

/**
 * The column schedule: one ruled line per column with its inferred kind, completeness, and the
 * profile statistics the API computed.
 */
export function ColumnProfiles({
  columns,
  rowCount,
}: {
  columns: readonly ColumnProfile[];
  rowCount: number;
}) {
  if (columns.length === 0) {
    return <p className="text-sm text-muted-foreground">This dataset has no columns.</p>;
  }
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
      {columns.map((column) => (
        <ColumnRow key={column.name} column={column} rowCount={rowCount} />
      ))}
    </ul>
  );
}
