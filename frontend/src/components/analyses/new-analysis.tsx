"use client";

import { Database } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { TextLink } from "@/components/common/links";
import { PageContainer, PageHeader } from "@/components/common/page-header";
import { EmptyState, ErrorState, InlineError } from "@/components/common/states";
import { QualityBadge } from "@/components/datasets/badges";
import { DatasetUploader } from "@/components/datasets/dataset-uploader";
import { Card, CardContent } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import { formatInteger } from "@/lib/format";
import { useDatasets, useDatasetSuggestions, useUsage } from "@/lib/query/hooks";
import { useSetups } from "@/lib/query/setup-hooks";
import { limitsInWords } from "@/lib/setups/form";
import { analysisBlocked } from "@/lib/usage";
import { useShown } from "@/lib/use-shown";
import { QuestionComposer } from "./question-composer";
import { useStartAnalysis } from "./use-start-analysis";

/** The address of this page with a dataset and, if one is chosen, a set-up. */
function address(datasetId: string, setupId: string | null): string {
  const setup = setupId ? `&setup=${encodeURIComponent(setupId)}` : "";
  return `/app/analyses/new?dataset=${encodeURIComponent(datasetId)}${setup}`;
}

/**
 * Choose a dataset and, if there are any, a set-up, then ask the first question of a new analysis.
 * The address holds the choices: the page stays mounted between visits, so a choice kept here
 * could be the one of an earlier visit.
 */
export function NewAnalysis() {
  const params = useSearchParams();
  const requested = params.get("dataset");
  const requestedSetup = params.get("setup");
  const datasets = useDatasets({ limit: 100 });
  const setups = useSetups();
  const usage = useUsage();
  const shown = useShown();
  const { start, pending } = useStartAnalysis();

  const items = datasets.data?.items ?? [];
  const dataset = items.find((item) => item.id === requested) ?? items[0];
  const suggestions = useDatasetSuggestions(dataset?.id);
  const blocked = analysisBlocked(usage.data);
  const requestedMissing =
    requested !== null &&
    datasets.isSuccess &&
    !datasets.isFetching &&
    !items.some((item) => item.id === requested);
  const setupItems = setups.data?.items ?? [];
  const setup = setupItems.find((item) => item.id === requestedSetup) ?? null;
  const setupMissing =
    requestedSetup !== null && setups.isSuccess && !setups.isFetching && setup === null;
  const choose = (id: string) =>
    window.history.replaceState(null, "", address(id, setup?.id ?? null));
  const chooseSetup = (datasetId: string, id: string) =>
    window.history.replaceState(null, "", address(datasetId, id || null));

  let body: React.ReactNode;
  if (datasets.isPending) {
    body = (
      <LoadingRegion label="Loading datasets" className="space-y-4">
        <Skeleton className="h-9 w-full max-w-md" />
        <Skeleton className="h-28 w-full" />
      </LoadingRegion>
    );
  } else if (datasets.isLoadingError) {
    body = (
      <ErrorState
        error={datasets.error}
        title="Your datasets could not be loaded"
        onRetry={() => void datasets.refetch()}
        retrying={datasets.isFetching}
      />
    );
  } else if (!dataset) {
    body = (
      <div className="space-y-4">
        <EmptyState
          icon={Database}
          title="Upload a dataset first"
          description="An analysis needs a dataset to work on. Upload a file below or try the sample dataset."
        />
        <DatasetUploader
          onUploaded={(uploaded) => {
            if (shown.current) choose(uploaded.id);
          }}
        />
      </div>
    );
  } else {
    body = (
      <Card>
        <CardContent className="space-y-5 p-4 sm:p-5">
          {requestedMissing ? (
            <InlineError>
              The dataset in the link was not found. Another dataset is selected instead.
            </InlineError>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="analysis-dataset">Dataset</Label>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <NativeSelect
                id="analysis-dataset"
                className="sm:max-w-md"
                value={dataset.id}
                onChange={(event) => choose(event.target.value)}
              >
                {items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </NativeSelect>
              <p className="tabular flex items-center gap-2 text-sm text-muted-foreground">
                {formatInteger(dataset.row_count)} rows × {formatInteger(dataset.column_count)}{" "}
                columns
                <QualityBadge score={dataset.quality_score} />
                <TextLink href={`/app/datasets/${dataset.id}`}>View</TextLink>
              </p>
            </div>
          </div>

          {setupMissing ? (
            <InlineError>
              The set-up in the link was not found. The analysis starts without one.
            </InlineError>
          ) : null}
          {setupItems.length > 0 ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="analysis-setup">Set-up</Label>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <NativeSelect
                  id="analysis-setup"
                  className="sm:max-w-md"
                  value={setup?.id ?? ""}
                  aria-describedby="analysis-setup-hint"
                  onChange={(event) => chooseSetup(dataset.id, event.target.value)}
                >
                  <option value="">None</option>
                  {setupItems.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </NativeSelect>
                <p className="text-sm text-muted-foreground">
                  <TextLink href="/app/setups">Manage set-ups</TextLink>
                </p>
              </div>
              <p id="analysis-setup-hint" className="text-xs leading-5 text-muted-foreground">
                {setup
                  ? `The analysis keeps a copy of this set-up, also for follow-up questions.${
                      limitsInWords(setup) ? ` It is limited to ${limitsInWords(setup)}.` : ""
                    }`
                  : "A set-up adds what you saved for the analyst to keep to: your terms, what to look at, who the report is for."}
              </p>
            </div>
          ) : null}

          <QuestionComposer
            label="Your question"
            placeholder="What would you like to know about this dataset?"
            submitLabel="Start analysis"
            rows={3}
            autoFocus
            onSubmit={(question) => start(dataset.id, question, setup?.id ?? null)}
            pending={pending}
            blockedReason={blocked}
            suggestions={blocked ? [] : (suggestions.data?.questions ?? [])}
          />

          <p className="text-xs leading-5 text-muted-foreground">
            An analysis usually takes 40–120 seconds. Column names, summary statistics and
            aggregated results are sent to the AI model to plan the work and write the report; the
            numbers themselves are computed from your data by deterministic tools.
            {setup ? " The instructions of the set-up are sent to the model too." : ""}
            {usage.data
              ? ` You have used ${usage.data.analyses_today} of ${usage.data.daily_analysis_limit} analyses in the last 24 hours.`
              : ""}
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <PageContainer className="max-w-4xl">
      <PageHeader
        back={{ href: "/app/analyses", label: "Analyses" }}
        title="New analysis"
        description="Ask a question in plain language. You can ask follow-up questions once the first report is ready."
      />
      {body}
    </PageContainer>
  );
}
