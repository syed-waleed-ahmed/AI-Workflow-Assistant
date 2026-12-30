"use client";

import { Database, Plus } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { StatusBadge } from "@/components/analyses/status-badge";
import { PageContainer } from "@/components/common/page-header";
import { EmptyState, ErrorState } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import type { AnalysisSummary } from "@/lib/api/types";
import { isActiveStatus } from "@/lib/api/types";
import { formatInteger } from "@/lib/format";
import { useAnalyses, useDatasets, useMe, useReports, useUsage } from "@/lib/query/hooks";
import { analysisBlocked } from "@/lib/usage";
import { Onboarding } from "./onboarding";
import { QuickStart } from "./quick-start";
import { RecentWork } from "./recent-work";
import { StatTiles } from "./stat-tiles";
import { WorkflowNotices } from "./workflow-notices";

function ActiveBanner({ analysis }: { analysis: AnalysisSummary }) {
  return (
    <Link
      href={`/app/analyses/${analysis.id}`}
      className="flex items-center gap-3 rounded-lg border border-primary/40 bg-accent-soft px-4 py-3 transition-colors hover:border-primary"
    >
      <StatusBadge status={analysis.status} />
      <span className="min-w-0 flex-1 truncate text-sm font-medium">{analysis.title}</span>
      <span className="hidden shrink-0 text-sm font-medium text-accent-text underline-offset-4 sm:inline">
        View progress
      </span>
    </Link>
  );
}

function DashboardSkeleton() {
  return (
    <LoadingRegion label="Loading your dashboard" className="space-y-6">
      <Skeleton className="h-48 w-full" />
      <div className="grid gap-6 lg:grid-cols-2">
        <Skeleton className="h-56" />
        <Skeleton className="h-56" />
      </div>
    </LoadingRegion>
  );
}

/** The signed-in home: quick start, what is running, recent work and usage against limits. */
export function DashboardView() {
  const me = useMe();
  const usage = useUsage();
  const datasets = useDatasets({ limit: 5 });
  const analyses = useAnalyses({ limit: 5 });
  // Only the total is shown.
  const reports = useReports({ limit: 1 });

  const firstName = me.data?.name.trim().split(/\s+/)[0];
  const loading = datasets.isPending || analyses.isPending;
  const failed = datasets.isLoadingError ? datasets : analyses.isLoadingError ? analyses : null;

  let body: ReactNode;
  if (loading) {
    body = <DashboardSkeleton />;
  } else if (failed) {
    body = (
      <ErrorState
        error={failed.error}
        title="Your dashboard could not be loaded"
        onRetry={() => {
          void datasets.refetch();
          void analyses.refetch();
        }}
        retrying={datasets.isFetching || analyses.isFetching}
      />
    );
  } else if (datasets.data && analyses.data) {
    const isNewUser = datasets.data.total === 0 && analyses.data.total === 0;
    const active = analyses.data.items.find((item) => isActiveStatus(item.status));

    body = isNewUser ? (
      <Onboarding />
    ) : (
      <>
        <StatTiles
          stats={[
            {
              label: "Datasets",
              value: formatInteger(datasets.data.total),
              href: "/app/datasets",
            },
            {
              label: "Analyses",
              value: formatInteger(analyses.data.total),
              href: "/app/analyses",
            },
            {
              label: "Reports",
              value: reports.data ? formatInteger(reports.data.total) : "—",
              href: "/app/analyses",
            },
          ]}
        />

        {active ? <ActiveBanner analysis={active} /> : null}

        {datasets.data.total > 0 ? (
          <QuickStart datasets={datasets.data.items} blocked={analysisBlocked(usage.data)} />
        ) : (
          <EmptyState
            icon={Database}
            title="No datasets"
            description="Your earlier analyses are still here, but you need a dataset to start a new one."
            action={
              <Button size="sm" asChild>
                <Link href="/app/datasets">
                  <Plus aria-hidden="true" />
                  Upload a dataset
                </Link>
              </Button>
            }
          />
        )}

        <RecentWork analyses={analyses.data.items} datasets={datasets.data.items} />
      </>
    );
  }

  return (
    <PageContainer>
      <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="space-y-1">
          <h1 className="text-2xl leading-8 font-semibold tracking-tight">
            {firstName ? `Welcome, ${firstName}` : "Welcome"}
          </h1>
          <p className="max-w-xl text-sm text-muted-foreground">
            Ask questions of your data and get reports you can trace back to the computation.
          </p>
        </div>
        <Button asChild className="w-fit">
          <Link href="/app/analyses/new">
            <Plus aria-hidden="true" />
            New analysis
          </Link>
        </Button>
      </header>

      <WorkflowNotices />
      {body}
    </PageContainer>
  );
}
