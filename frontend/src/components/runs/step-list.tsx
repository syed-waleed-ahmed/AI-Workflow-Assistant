"use client";

import { ChevronRight, Waypoints } from "lucide-react";
import { useCallback, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Run, RunEvent, StepRun } from "@/lib/api/types";
import { formatDuration } from "@/lib/format";
import { useMediaQuery } from "@/lib/use-media-query";
import { useNow } from "@/lib/use-now";
import { useStoredChoice } from "@/lib/use-stored-choice";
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
import { RunDiagram } from "./run-diagram";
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
  /** Whether this is the step that was chosen on the diagram. */
  marked: boolean;
}

function StepItem({ run, step, number, events, marked }: StepItemProps) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <li
      data-step={step.step_id}
      className={cn(
        "grid scroll-mt-18 grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2 px-4 py-3 sm:gap-x-3 sm:px-5",
        marked && "bg-accent-soft",
      )}
    >
      <span aria-hidden="true" className="tabular text-sm leading-6 text-muted-foreground">
        {number}
      </span>
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          {/* The diagram sends the focus here, so that reading goes on at the step that was chosen. */}
          <h3
            tabIndex={-1}
            className="min-w-0 rounded-sm text-sm leading-6 font-medium wrap-break-word"
          >
            {step.name}
          </h3>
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

/** From this width on there is room for the diagram beside the list. */
const BESIDE = "(min-width: 1024px)";
const DIAGRAM = ["off", "on"] as const;

/**
 * The steps of a run in the order in which they run, each with its state and its result. On a wide
 * screen a diagram of the same steps can stand beside the list.
 */
export function StepList({ run, events }: { run: Run; events: readonly RunEvent[] }) {
  const wide = useMediaQuery(BESIDE);
  const [wanted, setWanted] = useStoredChoice("awa.run.diagram", DIAGRAM, "off");
  const diagram = wide && wanted === "on";
  const [chosen, setChosen] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);

  const choose = useCallback((stepId: string) => {
    setChosen(stepId);
    const row = [...(list.current?.children ?? [])].find(
      (item) => item instanceof HTMLElement && item.dataset.step === stepId,
    );
    // Only as far as needed: a row that is on screen already stays where it is.
    row?.scrollIntoView?.({ block: "nearest" });
    row?.querySelector<HTMLElement>("h3")?.focus({ preventScroll: true });
  }, []);

  return (
    <section aria-labelledby="run-steps" className="space-y-3">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h2 id="run-steps" className="text-sm font-semibold">
          Steps
        </h2>
        {wide ? (
          <Button
            variant="outline"
            size="sm"
            aria-pressed={diagram}
            onClick={() => setWanted(diagram ? "off" : "on")}
            className={cn(diagram && "border-transparent bg-accent-soft text-accent-text")}
          >
            <Waypoints aria-hidden="true" />
            Diagram
          </Button>
        ) : null}
      </div>
      <div
        className={cn(
          diagram && "grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]",
        )}
      >
        {diagram ? (
          <div className="sticky top-18 h-[min(34rem,calc(100dvh-5.5rem))]">
            <RunDiagram run={run} chosen={chosen} onChoose={choose} />
          </div>
        ) : null}
        <ol ref={list} className="divide-y divide-border rounded-lg border border-border bg-card">
          {run.steps.map((step, index) => (
            <StepItem
              key={step.id}
              run={run}
              step={step}
              number={index + 1}
              events={events}
              marked={diagram && chosen === step.step_id}
            />
          ))}
        </ol>
      </div>
    </section>
  );
}
