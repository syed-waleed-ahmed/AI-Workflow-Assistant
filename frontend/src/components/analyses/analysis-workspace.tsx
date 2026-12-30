"use client";

import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { PageContainer } from "@/components/common/page-header";
import { ResourceError } from "@/components/common/resource-error";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import { groupTurns } from "@/lib/analysis/turns";
import { errorMessage, isMissing } from "@/lib/api/client";
import type { Analysis } from "@/lib/api/types";
import { isActiveStatus } from "@/lib/api/types";
import { useAnalysis, useDatasetSuggestions, useFollowUp, useUsage } from "@/lib/query/hooks";
import { analysisBlocked } from "@/lib/usage";
import { AnalysisHeader } from "./analysis-header";
import { QuestionComposer } from "./question-composer";
import { ReportSkeleton } from "./report-message";
import { TurnView } from "./turn-view";
import { useAnalysisRun } from "./use-analysis-run";

const MAX_FOLLOW_UPS = 3;

function WorkspaceSkeleton() {
  return (
    <PageContainer>
      <LoadingRegion label="Loading the analysis" className="space-y-6">
        <div className="space-y-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-7 w-2/3" />
          <Skeleton className="h-4 w-40" />
        </div>
        <Skeleton className="ml-auto h-16 w-2/3" />
        <ReportSkeleton />
      </LoadingRegion>
    </PageContainer>
  );
}

function Conversation({ analysis }: { analysis: Analysis }) {
  const run = useAnalysisRun(analysis);
  const followUp = useFollowUp(analysis.id);
  const suggestions = useDatasetSuggestions(analysis.dataset_id ?? undefined);
  const usage = useUsage();
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const seenTurn = useRef(run.turn);

  const turns = groupTurns(analysis.messages);
  const datasetGone = analysis.dataset_id === null;
  const blocked = isActiveStatus(run.status)
    ? "You can send a follow-up when this analysis finishes."
    : analysisBlocked(usage.data);
  const canAsk = !datasetGone && !blocked;

  useEffect(() => {
    // Bring a newly asked question into view. Opening a conversation starts at the top.
    if (run.turn > seenTurn.current) bottomRef.current?.scrollIntoView?.({ block: "end" });
    seenTurn.current = run.turn;
  }, [run.turn]);

  const ask = async (question: string) => {
    try {
      await followUp.mutateAsync(question);
    } catch (error) {
      toast.error(errorMessage(error, "The question could not be sent. Please try again."));
      throw error;
    }
  };

  const asked = new Set(turns.map((turn) => turn.question?.content.trim().toLowerCase()));
  const followUps = (suggestions.data?.questions ?? [])
    .filter((question) => !asked.has(question.trim().toLowerCase()))
    .slice(0, MAX_FOLLOW_UPS);

  return (
    <div className="flex min-h-full flex-1 flex-col">
      <PageContainer className="flex-1 pb-4">
        <AnalysisHeader analysis={analysis} status={run.status} />

        <div className="flex flex-col gap-10">
          {turns.map((turn) => (
            <TurnView
              key={turn.turn}
              turn={turn}
              run={turn.turn === run.turn ? run : null}
              since={analysis.started_at ?? turn.question?.created_at ?? analysis.created_at}
              onRetry={canAsk ? (question) => void ask(question).catch(() => undefined) : undefined}
              retrying={followUp.isPending}
            />
          ))}
        </div>
        <div ref={bottomRef} aria-hidden="true" />
      </PageContainer>

      <div data-print="hide" className="sticky bottom-0 z-20 border-t border-border bg-background">
        <div className="mx-auto w-full max-w-6xl px-4 py-3 sm:px-6 lg:px-8">
          {datasetGone ? (
            <p className="text-sm text-muted-foreground">
              The dataset for this analysis was deleted, so it cannot be continued.
            </p>
          ) : (
            <QuestionComposer
              label="Ask a follow-up question"
              placeholder="Ask a follow-up about this dataset…"
              submitLabel="Ask"
              onSubmit={ask}
              pending={followUp.isPending}
              blockedReason={blocked}
              suggestions={canAsk ? followUps : []}
              suggestionsLabel="Suggested follow-ups"
              compactSuggestions
              rows={1}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/** The analysis workspace: the conversation, live progress, reports and the follow-up box. */
export function AnalysisWorkspace({ analysisId }: { analysisId: string }) {
  const analysis = useAnalysis(analysisId);

  if (analysis.isPending) return <WorkspaceSkeleton />;
  if (analysis.isLoadingError || isMissing(analysis.error)) {
    return (
      <ResourceError
        query={analysis}
        noun="analysis"
        back={{ href: "/app/analyses", label: "Back to analyses" }}
      />
    );
  }
  return <Conversation analysis={analysis.data} />;
}
