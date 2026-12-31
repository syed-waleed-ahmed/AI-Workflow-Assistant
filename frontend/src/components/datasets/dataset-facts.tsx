import type { ReactNode } from "react";
import type { Dataset } from "@/lib/api/types";
import { formatBytes, formatDate, formatDateTime, formatInteger } from "@/lib/format";
import { cn } from "@/lib/utils";

const CELL = "bg-background px-4 py-3";

/** Whether a step of a workflow made this table. Nobody has uploaded it, and it does not stay. */
export function isRunTable(dataset: Pick<Dataset, "file_format">): boolean {
  return dataset.file_format === "run";
}

export function Fact({
  label,
  value,
  className,
}: {
  label: string;
  value: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 space-y-0.5", className)}>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="tabular truncate text-base font-semibold">{value}</dd>
    </div>
  );
}

/** The file's facts as one ruled row; the hairlines are the grid's gap showing through. */
export function DatasetFacts({ dataset }: { dataset: Dataset }) {
  const ofRun = isRunTable(dataset);
  return (
    <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-3 lg:grid-cols-6">
      <Fact className={CELL} label="Rows" value={formatInteger(dataset.row_count)} />
      <Fact className={CELL} label="Columns" value={formatInteger(dataset.column_count)} />
      <Fact className={CELL} label="File size" value={formatBytes(dataset.original_size_bytes)} />
      <Fact className={CELL} label="Stored size" value={formatBytes(dataset.stored_size_bytes)} />
      <Fact
        className={CELL}
        label="Format"
        value={ofRun ? "Table of a run" : dataset.file_format.toUpperCase()}
      />
      <Fact
        className={CELL}
        label={ofRun ? "Created" : "Uploaded"}
        value={
          <span title={formatDateTime(dataset.created_at)}>{formatDate(dataset.created_at)}</span>
        }
      />
    </dl>
  );
}
