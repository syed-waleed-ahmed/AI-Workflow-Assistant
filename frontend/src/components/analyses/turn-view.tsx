import { Ban, CircleAlert, RotateCw } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { Turn } from "@/lib/analysis/turns";
import type { AnalysisMessage } from "@/lib/api/types";
import { ActivityTimeline } from "./activity-timeline";
import { ReportMessage, ReportSkeleton } from "./report-message";
import type { AnalysisRun } from "./use-analysis-run";

function QuestionBubble({ message }: { message: AnalysisMessage }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[min(100%,42rem)] rounded-lg border border-border bg-surface px-4 py-3">
        <p className="mb-1 text-xs font-medium text-muted-foreground">You asked</p>
        <p className="text-sm leading-6 wrap-break-word whitespace-pre-wrap">{message.content}</p>
      </div>
    </div>
  );
}

function Answer({ message }: { message: AnalysisMessage }) {
  if (message.report_id) return <ReportMessage reportId={message.report_id} />;
  return <p className="text-sm leading-6 wrap-break-word whitespace-pre-wrap">{message.content}</p>;
}

/** Why the latest question has no answer; nothing while the run is still going. */
function MissingAnswer({ run, retry }: { run: AnalysisRun; retry: ReactNode }) {
  if (run.status === "failed") {
    return (
      <div
        role="alert"
        className="flex flex-col gap-3 rounded-lg border border-border bg-destructive-soft p-4"
      >
        <div className="flex items-start gap-2.5 text-destructive-text">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div className="min-w-0 space-y-0.5 text-sm leading-6">
            <p className="font-medium">The analysis failed</p>
            <p className="wrap-break-word">{run.error || "No further detail was reported."}</p>
          </div>
        </div>
        {retry ? <div>{retry}</div> : null}
      </div>
    );
  }
  if (run.status === "cancelled") {
    return (
      <div className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Ban className="size-4" aria-hidden="true" />
          This analysis was cancelled before it produced a report.
        </p>
        {retry ? <div>{retry}</div> : null}
      </div>
    );
  }
  if (run.status === "completed") {
    return run.refreshing ? (
      <ReportSkeleton />
    ) : (
      <p className="text-sm text-muted-foreground">
        The analysis finished but no report was stored for it.
      </p>
    );
  }
  return null;
}

interface TurnViewProps {
  turn: Turn;
  /** The run behind the latest turn; null for the turns before it. */
  run: AnalysisRun | null;
  /** Start of the run, for the elapsed time. */
  since: string;
  /** Asks the question again; omitted when the conversation cannot be continued. */
  onRetry?: (question: string) => void;
  retrying: boolean;
}

/** One question with the progress of its run and its answer. */
export function TurnView({ turn, run, since, onRetry, retrying }: TurnViewProps) {
  const question = turn.question?.content;

  let outcome: ReactNode;
  if (turn.answer) {
    outcome = <Answer message={turn.answer} />;
  } else if (run) {
    const retry =
      onRetry && question ? (
        <Button variant="outline" size="sm" onClick={() => onRetry(question)} loading={retrying}>
          {retrying ? null : <RotateCw aria-hidden="true" />}
          Ask again
        </Button>
      ) : null;
    outcome = <MissingAnswer run={run} retry={retry} />;
  } else {
    outcome = (
      <p className="text-sm text-muted-foreground">No report was produced for this question.</p>
    );
  }

  return (
    <section aria-label={`Question ${turn.turn}`} className="flex flex-col gap-4">
      {turn.question ? <QuestionBubble message={turn.question} /> : null}
      {run ? (
        <ActivityTimeline
          events={run.events}
          status={run.status}
          since={since}
          onReconnect={run.reconnect}
        />
      ) : null}
      {outcome}
    </section>
  );
}
