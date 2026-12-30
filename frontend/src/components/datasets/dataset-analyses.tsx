"use client";

import { AnalysisList } from "@/components/analyses/analysis-list";
import { TextLink } from "@/components/common/links";
import { ErrorState } from "@/components/common/states";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import { useAnalyses } from "@/lib/query/hooks";

/** The latest analyses of one dataset. */
export function DatasetAnalyses({ datasetId }: { datasetId: string }) {
  const analyses = useAnalyses({ dataset_id: datasetId, limit: 20 });
  if (analyses.isPending) {
    return (
      <LoadingRegion label="Loading analyses" className="space-y-2">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-14 w-full" />
      </LoadingRegion>
    );
  }
  if (analyses.isLoadingError) {
    return (
      <ErrorState
        error={analyses.error}
        title="Analyses could not be loaded"
        onRetry={() => void analyses.refetch()}
        retrying={analyses.isFetching}
      />
    );
  }
  if (analyses.data.total === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No analyses of this dataset yet.{" "}
        <TextLink href={`/app/analyses/new?dataset=${datasetId}`}>Ask the first question</TextLink>.
      </p>
    );
  }
  return <AnalysisList items={analyses.data.items} showDataset={false} />;
}
