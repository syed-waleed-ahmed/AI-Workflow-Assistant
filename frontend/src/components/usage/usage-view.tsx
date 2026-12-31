"use client";

import { ChartColumn, Download } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { ChartRenderer } from "@/components/charts/chart-renderer";
import { PageContainer, PageHeader } from "@/components/common/page-header";
import { EmptyState, ErrorState } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api/client";
import { downloadUsageHistory } from "@/lib/api/download";
import type { UsageHistory } from "@/lib/api/types";
import { formatInteger } from "@/lib/format";
import { useUsageHistory } from "@/lib/query/hooks";
import {
  activityChart,
  DEFAULT_PERIOD,
  hasActivity,
  isPeriod,
  PERIODS,
  tokensChart,
  type Period,
} from "@/lib/usage-history";
import { cn } from "@/lib/utils";
import { UsageSummary } from "./usage-summary";
import { ModelsTable, StepsTable, WorkflowsTable } from "./usage-tables";

/** The period lives in the address, so that a reload and a link show the same days. */
function usePeriod(): [Period, (next: Period) => void] {
  const days = Number(useSearchParams().get("days"));
  const setPeriod = (next: Period) => {
    window.history.replaceState(
      null,
      "",
      next === DEFAULT_PERIOD ? "/app/usage" : `/app/usage?days=${next}`,
    );
  };
  return [isPeriod(days) ? days : DEFAULT_PERIOD, setPeriod];
}

function ExportButton({ days }: { days: Period }) {
  const [pending, setPending] = useState(false);
  const save = async () => {
    setPending(true);
    try {
      toast.success(`Downloaded ${await downloadUsageHistory(days)}`);
    } catch (error) {
      toast.error(errorMessage(error, "The export failed. Please try again."));
    } finally {
      setPending(false);
    }
  };
  return (
    <Button variant="outline" size="sm" loading={pending} onClick={() => void save()}>
      {pending ? null : <Download aria-hidden="true" />}
      Export days as CSV
    </Button>
  );
}

/** What the counts leave out, said where it applies. */
function RunsNote({ runs }: { runs: NonNullable<UsageHistory["runs"]> }) {
  return (
    <p className="max-w-3xl text-xs leading-5 text-muted-foreground">
      Runs are counted from the runs that are stored, by the day they started. A run you deleted is
      no longer counted.
      {runs.complete
        ? null
        : ` Only your newest ${formatInteger(runs.runs_kept)} runs are kept, so the earlier days of this period can show fewer runs than there were.`}
    </p>
  );
}

function Filled({ history }: { history: UsageHistory }) {
  const tokens = history.daily.some((day) => day.prompt_tokens + day.completion_tokens > 0);
  return (
    <>
      <UsageSummary history={history} />
      <div className="grid gap-4 xl:grid-cols-2">
        <ChartRenderer chart={activityChart(history)} />
        {tokens ? <ChartRenderer chart={tokensChart(history)} /> : null}
      </div>
      {history.runs ? <RunsNote runs={history.runs} /> : null}
      <ModelsTable models={history.models} />
      <WorkflowsTable workflows={history.workflows} />
      <StepsTable steps={history.steps} />
    </>
  );
}

export function UsageView() {
  const [days, setDays] = usePeriod();
  const history = useUsageHistory(days);

  let body: React.ReactNode;
  if (history.isPending) {
    body = (
      <LoadingRegion label="Loading usage" className="space-y-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-72 w-full" />
      </LoadingRegion>
    );
  } else if (history.isLoadingError) {
    body = (
      <ErrorState
        error={history.error}
        title="Your usage could not be loaded"
        onRetry={() => void history.refetch()}
        retrying={history.isFetching}
      />
    );
  } else if (!hasActivity(history.data)) {
    body = (
      <EmptyState
        icon={ChartColumn}
        title={`Nothing in the last ${history.data.days} days`}
        description="No analysis ended, no workflow ran and no request went to the AI model in this period."
        action={
          <Button size="sm" asChild>
            <Link href="/app/analyses/new">Start an analysis</Link>
          </Button>
        }
      />
    );
  } else {
    body = (
      // The figures of the period before stay until the next ones are there, but not as if they were them.
      <div
        aria-busy={history.isPlaceholderData || undefined}
        className={cn("flex flex-col gap-6", history.isPlaceholderData && "opacity-60")}
      >
        <Filled history={history.data} />
      </div>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        title="Usage"
        description="What this account did, counted from what is stored. A day is a day in UTC."
        actions={
          <>
            <div className="flex items-center gap-2">
              <Label htmlFor="usage-period" className="text-sm text-muted-foreground">
                Period
              </Label>
              <NativeSelect
                id="usage-period"
                className="h-8 w-36"
                value={days}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  if (isPeriod(next)) setDays(next);
                }}
              >
                {PERIODS.map((period) => (
                  <option key={period} value={period}>
                    Last {period} days
                  </option>
                ))}
              </NativeSelect>
            </div>
            <ExportButton days={days} />
          </>
        }
      />
      {body}
    </PageContainer>
  );
}
