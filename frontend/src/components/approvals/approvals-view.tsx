"use client";

import { Ban, Check, CircleCheckBig, Info } from "lucide-react";
import { useEffect, useRef } from "react";
import { DateTime } from "@/components/common/date-time";
import { TextLink } from "@/components/common/links";
import { PageContainer, PageHeader } from "@/components/common/page-header";
import { EmptyState, ErrorState } from "@/components/common/states";
import { Badge } from "@/components/ui/badge";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import type { Approval, Run } from "@/lib/api/types";
import { isActiveRun } from "@/lib/api/types";
import { formatInteger, formatRelative } from "@/lib/format";
import { useApprovals } from "@/lib/query/workflow-hooks";
import { useNow } from "@/lib/use-now";
import { useVisitState } from "@/lib/use-visit-state";
import { cn } from "@/lib/utils";
import { ApprovalAnswer, CONSEQUENCES, type Decision } from "./approval-answer";

interface Outcome {
  kind: Decision | "gone";
  text: string;
  runId: string;
}

const OUTCOME_ICONS = { approve: Check, reject: Ban, gone: Info };

function outcomeOf(approval: Approval, decision: Decision, run: Run): Outcome {
  const going = isActiveRun(run.status);
  const text =
    decision === "approve"
      ? `You approved “${approval.name}”. ${going ? "The run goes on." : "The run has ended."}`
      : `You rejected “${approval.name}”. Nothing after it runs. ${
          going ? "The other steps of the run go on." : "The run has ended."
        }`;
  return { kind: decision, text, runId: run.id };
}

/** What came of the last answer. It takes the focus, because the approval itself is gone. */
function OutcomeNotice({ outcome }: { outcome: Outcome }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), [outcome]);
  const Icon = OUTCOME_ICONS[outcome.kind];
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="flex items-start gap-2.5 rounded-lg border border-border bg-surface px-4 py-3 text-sm leading-6"
    >
      <Icon
        className={cn(
          "mt-1 size-4 shrink-0",
          outcome.kind === "approve" ? "text-success-text" : "text-muted-foreground",
        )}
        aria-hidden="true"
      />
      <p className="min-w-0 wrap-break-word">
        {outcome.text} <TextLink href={`/app/runs/${outcome.runId}`}>Open the run</TextLink>
      </p>
    </div>
  );
}

/** Everything that waits for an answer, the oldest first. */
export function ApprovalsView() {
  const approvals = useApprovals();
  const now = useNow(30_000);
  const [outcome, setOutcome] = useVisitState<Outcome | null>(null);

  let body: React.ReactNode;
  if (approvals.isPending) {
    body = (
      <LoadingRegion label="Loading approvals" className="space-y-3">
        <Skeleton className="h-56 w-full" />
        <Skeleton className="h-56 w-full" />
      </LoadingRegion>
    );
  } else if (approvals.isLoadingError) {
    body = (
      <ErrorState
        error={approvals.error}
        title="Your approvals could not be loaded"
        onRetry={() => void approvals.refetch()}
        retrying={approvals.isFetching}
      />
    );
  } else if (approvals.data.items.length === 0) {
    body = (
      <EmptyState
        icon={CircleCheckBig}
        title="Nothing waits for you"
        description="When a workflow reaches an approval step, it stops there and asks you here. It goes on after your answer."
      />
    );
  } else {
    const { items, total } = approvals.data;
    body = (
      <div className="space-y-3">
        <ul className="space-y-4">
          {items.map((approval) => (
            <li
              key={approval.id}
              className="space-y-3 rounded-lg border border-border bg-card p-4 sm:p-5"
            >
              <div className="space-y-1">
                <h2 className="text-sm leading-6 font-semibold wrap-break-word">{approval.name}</h2>
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 text-muted-foreground">
                  {approval.is_test ? <Badge tone="outline">Test: nothing is sent</Badge> : null}
                  <span className="min-w-0 wrap-break-word">{approval.workflow_name}</span>
                  <span>
                    Waits since <DateTime iso={approval.waiting_since} /> (
                    {formatRelative(approval.waiting_since, now)})
                  </span>
                  <TextLink href={`/app/runs/${approval.run_id}`}>Open the run</TextLink>
                </p>
              </div>
              <ApprovalAnswer
                approval={approval}
                onAnswered={(decision, run) => setOutcome(outcomeOf(approval, decision, run))}
                onGone={(message) =>
                  setOutcome({
                    kind: "gone",
                    text: `“${approval.name}”: ${message}`,
                    runId: approval.run_id,
                  })
                }
              />
            </li>
          ))}
        </ul>
        {total > items.length ? (
          <p className="text-sm text-muted-foreground">
            These are the oldest {formatInteger(items.length)} of {formatInteger(total)}.
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        title="Approvals"
        description={`Steps that wait for your answer, the oldest first. ${CONSEQUENCES}`}
      />
      {outcome ? <OutcomeNotice outcome={outcome} /> : null}
      {body}
    </PageContainer>
  );
}
