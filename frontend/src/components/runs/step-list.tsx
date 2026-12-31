"use client";

import { ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import type { Run, RunEvent, StepRun } from "@/lib/api/types";
import { formatDuration } from "@/lib/format";
import { useNow } from "@/lib/use-now";
import { cn } from "@/lib/utils";
import {
  branchSentence,
  isRejected,
  isUncertain,
  skipSentence,
  waitReason,
} from "@/lib/workflows/run-view";
import { STEP_INFO } from "@/lib/workflows/steps";
import { Duration } from "./duration";
import { StepBadge } from "./step-badge";
import { hasDetails, StepDetails } from "./step-details";

/** Why a queued step has not started, and when it does, if it has to wait for that. */
function StartsLater({ step, events }: { step: StepRun; events: readonly RunEvent[] }) {
  const now = useNow(1000);
  const seconds = (new Date(step.available_at).getTime() - now) / 1000;
  if (!(seconds > 1)) return null;
  const reason = waitReason(step, events);
  return (
    <p
      className={cn(
        "text-sm leading-6 wrap-break-word",
        reason?.level === "info" ? "text-muted-foreground" : "text-warning-text",
      )}
    >
      {reason ? `${reason.message} ` : null}
      Next try in <span className="tabular">{formatDuration(seconds)}</span>.
    </p>
  );
}

const asks = (step: StepRun) => step.type === "approval" && step.status === "waiting";

/** What there is to say about a step: its result, or why it has none. */
function StepText({ run, step, events }: { run: Run; step: StepRun; events: readonly RunEvent[] }) {
  const quiet = "text-sm leading-6 wrap-break-word text-muted-foreground";
  switch (step.status) {
    case "queued":
      return <StartsLater step={step} events={events} />;
    case "failed":
      return step.error ? (
        <p
          className={cn(
            "text-sm leading-6 wrap-break-word",
            isUncertain(step) ? "text-warning-text" : "text-destructive-text",
          )}
        >
          {step.error}
        </p>
      ) : null;
    case "skipped":
      return <p className={quiet}>{skipSentence(run, step)}</p>;
    case "cancelled": {
      // That the run was cancelled stands at the top of the page.
      const text = isRejected(step)
        ? step.output?.summary
        : run.cancel_requested
          ? null
          : step.error;
      return text ? <p className={quiet}>{text}</p> : null;
    }
    default: {
      // An approval that waits stands at the top of the page, with its message.
      if (asks(step)) return null;
      const branch = branchSentence(run, step);
      return (
        <>
          {step.output?.summary ? (
            <p className="text-sm leading-6 wrap-break-word">{step.output.summary}</p>
          ) : null}
          {branch ? <p className={quiet}>{branch}</p> : null}
        </>
      );
    }
  }
}

function StepFacts({ step }: { step: StepRun }) {
  return (
    <p className="flex flex-wrap gap-x-2 text-xs leading-5 text-muted-foreground">
      <span>{STEP_INFO[step.type].label}</span>
      {step.started_at && step.status !== "queued" ? (
        <span>
          {step.finished_at ? "took " : "for "}
          <Duration from={step.started_at} to={step.finished_at} />
        </span>
      ) : null}
      {step.attempts > 1 ? <span>{step.attempts} attempts</span> : null}
    </p>
  );
}

interface StepItemProps {
  run: Run;
  step: StepRun;
  number: number;
  events: readonly RunEvent[];
}

function StepItem({ run, step, number, events }: StepItemProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <li className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2 px-4 py-3 sm:gap-x-3 sm:px-5">
      <span aria-hidden="true" className="tabular text-sm leading-6 text-muted-foreground">
        {number}
      </span>
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <h3 className="min-w-0 text-sm leading-6 font-medium wrap-break-word">{step.name}</h3>
          <StepBadge step={step} />
        </div>
        <StepFacts step={step} />
        <StepText run={run} step={step} events={events} />
        {hasDetails(step) && !asks(step) ? (
          <>
            <button
              type="button"
              aria-expanded={open}
              aria-controls={`${id}-details`}
              aria-label={`Details of ${step.name}`}
              onClick={() => setOpen((value) => !value)}
              className="-ml-1 flex h-7 w-fit items-center gap-1 rounded-sm pr-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
            >
              <ChevronRight
                className={cn("size-4 transition-transform", open && "rotate-90")}
                aria-hidden="true"
              />
              Details
            </button>
            <div id={`${id}-details`} hidden={!open} className="space-y-4 pt-1 pb-2">
              {open ? <StepDetails step={step} /> : null}
            </div>
          </>
        ) : null}
      </div>
    </li>
  );
}

/** The steps of a run in the order of the workflow, each with its state and its result. */
export function StepList({ run, events }: { run: Run; events: readonly RunEvent[] }) {
  return (
    <section aria-labelledby="run-steps" className="space-y-3">
      <h2 id="run-steps" className="text-sm font-semibold">
        Steps
      </h2>
      <ol className="divide-y divide-border rounded-lg border border-border bg-card">
        {run.steps.map((step, index) => (
          <StepItem key={step.id} run={run} step={step} number={index + 1} events={events} />
        ))}
      </ol>
    </section>
  );
}
