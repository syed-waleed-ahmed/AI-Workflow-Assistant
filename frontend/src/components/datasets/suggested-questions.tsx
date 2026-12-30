"use client";

import { MessageSquare } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useStartAnalysis } from "@/components/analyses/use-start-analysis";
import { Button } from "@/components/ui/button";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import { useDatasetSuggestions } from "@/lib/query/hooks";

/** Questions that fit the dataset; choosing one starts the analysis. */
export function SuggestedQuestions({ datasetId }: { datasetId: string }) {
  const suggestions = useDatasetSuggestions(datasetId);
  const { start, pending } = useStartAnalysis();
  const [started, setStarted] = useState<string | null>(null);

  let body: ReactNode;
  if (suggestions.isPending) {
    body = (
      <LoadingRegion label="Loading suggested questions" className="space-y-2">
        <Skeleton className="h-9 w-full" />
        <Skeleton className="h-9 w-5/6" />
        <Skeleton className="h-9 w-4/6" />
      </LoadingRegion>
    );
  } else if (suggestions.isLoadingError) {
    body = (
      <p className="text-sm text-muted-foreground">
        Suggestions could not be loaded.{" "}
        <Button variant="link" onClick={() => void suggestions.refetch()}>
          Try again
        </Button>
      </p>
    );
  } else if (suggestions.data.questions.length === 0) {
    body = (
      <p className="text-sm text-muted-foreground">
        No suggestions for this dataset. Ask your own question.
      </p>
    );
  } else {
    body = (
      <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
        {suggestions.data.questions.map((question) => (
          <li key={question}>
            <Button
              variant="ghost"
              className="h-auto w-full items-start justify-start rounded-none px-3 py-2.5 text-left leading-6 font-normal whitespace-normal hover:bg-surface focus-visible:-outline-offset-2 [&_svg]:mt-1"
              disabled={pending}
              loading={pending && started === question}
              onClick={() => {
                setStarted(question);
                void start(datasetId, question).catch(() => undefined);
              }}
            >
              {pending && started === question ? null : (
                <MessageSquare className="text-muted-foreground" aria-hidden="true" />
              )}
              <span className="min-w-0 wrap-break-word">{question}</span>
            </Button>
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section aria-labelledby="dataset-suggestions" className="min-w-0 space-y-3">
      <div className="space-y-1">
        <h2 id="dataset-suggestions" className="text-base leading-6 font-semibold">
          Suggested questions
        </h2>
        <p className="text-sm leading-6 text-muted-foreground">
          Generated from this dataset&apos;s columns. Selecting one starts an analysis.
        </p>
      </div>
      {body}
    </section>
  );
}
