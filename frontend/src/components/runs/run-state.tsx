"use client";

import { RotateCw } from "lucide-react";
import { useRef, useState, type RefObject } from "react";
import { toast } from "sonner";
import { ApprovalAnswer, CONSEQUENCES } from "@/components/approvals/approval-answer";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api/client";
import type { Run } from "@/lib/api/types";
import { isActiveRun } from "@/lib/api/types";
import { useConfirmDelivery, useRetryRun } from "@/lib/query/workflow-hooks";
import { useVisitState } from "@/lib/use-visit-state";
import {
  endedSteps,
  failedSteps,
  rejectedApprovals,
  runSentence,
  uncertainDeliveries,
  waitingApprovals,
} from "@/lib/workflows/run-view";
import { DeliveryQuestion } from "./delivery-question";

interface RunStateProps {
  run: Run;
  /** Takes the focus when a button that was used is about to disappear. */
  box: RefObject<HTMLElement | null>;
  /** Whether results and errors are still being read, so that nothing can be decided on them. */
  outdated: boolean;
  /** Set while the progress cannot be loaded; tries again at once. */
  onReconnect: (() => void) | null;
}

/** Where a run stands, and everything that a person can decide about it. */
export function RunState({ run, box, outdated, onReconnect }: RunStateProps) {
  const sentAgain = useRef(false);
  const retry = useRetryRun(run.id);
  const confirm = useConfirmDelivery(run.id);
  const [asking, setAsking] = useState(false);
  const [refusal, setRefusal] = useVisitState<string | null>(null);

  const active = isActiveRun(run.status);
  const approvals = waitingApprovals(run);
  const rejected = active ? rejectedApprovals(run) : [];
  const uncertain = outdated ? [] : uncertainDeliveries(run);
  const failed = run.status === "failed" && !outdated ? failedSteps(run) : [];
  const busy = retry.isPending || confirm.isPending;

  /** Something was decided, so an older refusal says nothing any more. */
  const done = (message: string | null = null) => {
    setRefusal(message);
    box.current?.focus();
  };
  const failure = (error: unknown) =>
    toast.error(errorMessage(error, "This could not be done. Please try again."));

  const tryAgain = (sendAgain: boolean) =>
    retry.mutate(
      { sendAgain },
      {
        onSuccess: () => {
          sentAgain.current = true;
          setAsking(false);
          done();
        },
        onError: (error) => {
          setAsking(false);
          failure(error);
        },
      },
    );

  const targets = uncertain.map((step) => step.delivery?.target).join(", ");
  return (
    <section
      ref={box}
      tabIndex={-1}
      aria-label="State of the run"
      className="space-y-4 rounded-lg border border-border bg-surface p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div role="status" className="min-w-0 space-y-1 text-sm leading-6 wrap-break-word">
          <p className="font-medium">{runSentence(run, outdated)}</p>
          {onReconnect ? (
            <p className="max-w-2xl text-warning-text">
              Its progress cannot be loaded right now, so this page may be out of date. The page
              keeps trying. The run itself is not affected.
            </p>
          ) : null}
        </div>
        <p className="tabular text-xs text-muted-foreground">
          {endedSteps(run)} of {run.steps.length} steps ended
        </p>
      </div>

      {onReconnect ? (
        <Button variant="outline" size="sm" onClick={onReconnect}>
          Try now
        </Button>
      ) : null}

      {refusal ? <p className="text-sm leading-6 wrap-break-word">{refusal}</p> : null}

      {approvals.map((step) => (
        <div key={step.id} className="space-y-3 border-t border-border pt-4">
          <h2 className="text-sm leading-6 font-semibold wrap-break-word">{step.name}</h2>
          {/* The polls know that it waits before its message is read, and nobody answers blindly. */}
          {typeof step.output?.message === "string" ? (
            <ApprovalAnswer
              approval={{
                id: step.id,
                run_id: run.id,
                name: step.name,
                message: step.output.message,
              }}
              hint={CONSEQUENCES}
              onAnswered={() => done()}
              onGone={(message) => done(`“${step.name}”: ${message}`)}
            />
          ) : (
            <p className="text-sm leading-6 text-muted-foreground">Loading its message…</p>
          )}
        </div>
      ))}

      {rejected.map((step) => (
        <p key={step.id} className="text-sm leading-6 wrap-break-word">
          “{step.name}” was rejected. Nothing after it runs. The other steps go on.
        </p>
      ))}

      {uncertain.map((step) => (
        <DeliveryQuestion
          key={step.id}
          step={step}
          answerable={!active}
          confirming={confirm.isPending && confirm.variables === step.id}
          disabled={busy}
          onArrived={() => confirm.mutate(step.id, { onSuccess: () => done(), onError: failure })}
          onSendAgain={() => {
            sentAgain.current = false;
            setAsking(true);
          }}
        />
      ))}

      {failed.length > 0 && uncertain.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t border-border pt-4">
          <p className="min-w-0 max-w-2xl text-sm leading-6 text-muted-foreground">
            A retry runs {failed.length === 1 ? "the failed step" : "the failed steps"} again, and
            the steps after {failed.length === 1 ? "it" : "them"}. All other results stay.
          </p>
          <Button size="sm" loading={retry.isPending} onClick={() => tryAgain(false)}>
            {retry.isPending ? null : <RotateCw aria-hidden="true" />}
            Retry from the failed step
          </Button>
        </div>
      ) : null}

      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title="Send the message again?"
        description={
          <>
            If the first message did arrive, <span className="font-medium">{targets}</span> gets it
            twice.
            {failed.length > 0
              ? ` This also runs ${failed.map((step) => `“${step.name}”`).join(", ")} again.`
              : null}
          </>
        }
        confirmLabel="Send it again"
        pending={retry.isPending}
        onConfirm={() => tryAgain(true)}
        onCloseAutoFocus={(event) => {
          // The button that opened this dialog is gone once the message is on its way.
          if (!sentAgain.current) return;
          event.preventDefault();
          done();
        }}
      />
    </section>
  );
}
