"use client";

import { ErrorState } from "@/components/common/states";
import { Progress } from "@/components/ui/progress";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import type { Usage } from "@/lib/api/types";
import { formatBytes, formatInteger } from "@/lib/format";
import { useUsage } from "@/lib/query/hooks";
import { analysisBlocked, usageLevel } from "@/lib/usage";

interface MeterProps {
  label: string;
  used: number;
  limit: number;
  /** Text for the "x of y" readout. */
  format?: (value: number) => string;
  hint?: string;
}

function Meter({ label, used, limit, format = formatInteger, hint }: MeterProps) {
  const { percent, tone } = usageLevel(used, limit);
  const readout = `${format(used)} of ${format(limit)}`;
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="text-muted-foreground">{label}</span>
        <span className="tabular font-medium whitespace-nowrap">{readout}</span>
      </div>
      <Progress value={percent} tone={tone} aria-label={`${label}: ${readout}`} />
      {hint ? <p className="text-xs leading-5 text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function Meters({ usage }: { usage: Usage }) {
  const byRuns = usage.storage_used_by_runs_bytes;
  return (
    <div className="grid max-w-md gap-5">
      <Meter
        label="Analyses (last 24 hours)"
        used={usage.analyses_today}
        limit={usage.daily_analysis_limit}
        hint={analysisBlocked(usage) ?? "Each question, including follow-ups, counts as one."}
      />
      <Meter
        label="Storage"
        used={usage.storage_used_bytes}
        limit={usage.storage_quota_bytes}
        format={formatBytes}
        hint={
          byRuns > 0
            ? `${formatBytes(byRuns)} of this is data from runs of your workflows. Deleting a run frees its part.`
            : undefined
        }
      />
      <Meter label="Datasets" used={usage.datasets} limit={usage.max_datasets} />
    </div>
  );
}

/** Live usage against the account limits reported by the API. */
export function UsageMeters() {
  const usage = useUsage();
  if (usage.isPending) {
    return (
      <LoadingRegion label="Loading usage" className="grid max-w-md gap-5">
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
      </LoadingRegion>
    );
  }
  if (usage.isLoadingError) {
    return (
      <ErrorState
        error={usage.error}
        title="Usage could not be loaded"
        onRetry={() => void usage.refetch()}
        retrying={usage.isFetching}
        className="py-6"
      />
    );
  }
  return <Meters usage={usage.data} />;
}

/** What the account holds, next to what it has used. */
export function UsageTotals() {
  const usage = useUsage();
  if (!usage.data) return null;
  const facts = [
    { label: "Analyses run in total", value: formatInteger(usage.data.analyses_total) },
    { label: "Reports stored", value: formatInteger(usage.data.reports) },
    { label: "Datasets stored", value: formatInteger(usage.data.datasets) },
  ];
  return (
    <dl className="mt-5 grid gap-4 border-t border-border pt-4 sm:grid-cols-3">
      {facts.map((fact) => (
        <div key={fact.label}>
          <dt className="text-sm text-muted-foreground">{fact.label}</dt>
          <dd className="tabular text-lg font-semibold">{fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}
