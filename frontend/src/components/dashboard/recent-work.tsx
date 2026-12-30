import { Database, MessagesSquare } from "lucide-react";
import Link from "next/link";
import { AnalysisList } from "@/components/analyses/analysis-list";
import { EmptyState } from "@/components/common/states";
import { QualityBadge } from "@/components/datasets/badges";
import type { AnalysisSummary, DatasetSummary } from "@/lib/api/types";
import { formatInteger } from "@/lib/format";

function SectionHeading({
  title,
  href,
  linkLabel,
}: {
  title: string;
  href: string;
  linkLabel: string;
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 className="text-sm font-semibold">{title}</h2>
      <Link
        href={href}
        className="rounded-sm text-sm text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline"
      >
        {linkLabel}
      </Link>
    </div>
  );
}

function DatasetPreviewList({ datasets }: { datasets: readonly DatasetSummary[] }) {
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
      {datasets.map((dataset) => (
        <li key={dataset.id}>
          <Link
            href={`/app/datasets/${dataset.id}`}
            className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-surface focus-visible:-outline-offset-2"
          >
            <Database className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium">{dataset.name}</p>
              <p className="tabular text-xs text-muted-foreground">
                {formatInteger(dataset.row_count)} rows × {formatInteger(dataset.column_count)}{" "}
                columns
              </p>
            </div>
            <QualityBadge score={dataset.quality_score} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The latest analyses and datasets side by side. */
export function RecentWork({
  analyses,
  datasets,
}: {
  analyses: readonly AnalysisSummary[];
  datasets: readonly DatasetSummary[];
}) {
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
      <section className="space-y-3" aria-label="Recent analyses">
        <SectionHeading title="Recent analyses" href="/app/analyses" linkLabel="View all" />
        {analyses.length > 0 ? (
          <AnalysisList items={analyses} />
        ) : (
          <EmptyState
            icon={MessagesSquare}
            title="No analyses yet"
            description="Ask a question about one of your datasets to create the first one."
            className="py-8"
          />
        )}
      </section>
      <section className="space-y-3" aria-label="Datasets">
        <SectionHeading title="Datasets" href="/app/datasets" linkLabel="View all" />
        {datasets.length > 0 ? (
          <DatasetPreviewList datasets={datasets} />
        ) : (
          <EmptyState
            icon={Database}
            title="No datasets"
            description="Upload a file to see it here."
            className="py-8"
          />
        )}
      </section>
    </div>
  );
}
