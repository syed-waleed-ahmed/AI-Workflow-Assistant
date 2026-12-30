import type { Run, RunEvent, StepRun, WorkflowStep } from "@/lib/api/types";

/*
 * What the page of a run says about a run and its steps. The API reports states; these functions
 * put them into words, and decide which questions are open.
 */

/** Steps that wait for a person. */
export function waitingApprovals(run: Run): StepRun[] {
  return run.steps.filter((step) => step.type === "approval" && step.status === "waiting");
}

/**
 * Whether the message of this step may have arrived or not. The record of a delivery outlives a
 * new attempt, so it only counts for a step that has failed.
 */
export function isUncertain(step: StepRun): boolean {
  return step.status === "failed" && step.delivery?.status === "unknown";
}

export function uncertainDeliveries(run: Run): StepRun[] {
  return run.steps.filter(isUncertain);
}

/** Steps that failed for certain, so that running them again repeats nothing. */
export function failedSteps(run: Run): StepRun[] {
  return run.steps.filter((step) => step.status === "failed" && !isUncertain(step));
}

/** Whether a person said no. The API stores that as a cancelled step with a name to it. */
export function isRejected(step: StepRun): boolean {
  return (
    step.type === "approval" &&
    step.status === "cancelled" &&
    step.output?.values?.decided_by !== undefined
  );
}

export function rejectedApprovals(run: Run): StepRun[] {
  return run.steps.filter(isRejected);
}

/** How many steps have nothing left to do, whatever came of them. */
export function endedSteps(run: Run): number {
  const ended = ["succeeded", "failed", "skipped", "cancelled"];
  return run.steps.filter((step) => ended.includes(step.status)).length;
}

const named = (steps: readonly StepRun[]) => steps.map((step) => `“${step.name}”`).join(", ");

/**
 * One sentence on where the run stands. Screen readers hear it when it changes. `outdated` says
 * that the polls know of the end of the run, but the reasons for it are still being read.
 */
export function runSentence(run: Run, outdated = false): string {
  if (outdated && (run.status === "failed" || run.status === "cancelled")) {
    return "The run has ended.";
  }
  switch (run.status) {
    case "running":
      return run.cancel_requested
        ? "The run is being cancelled. The step that is running now still ends."
        : "The run is in progress.";
    case "waiting":
      return waitingApprovals(run).length > 0
        ? `The run waits for your answer: ${named(waitingApprovals(run))}.`
        : "The run waits for the AI analyst. It goes on by itself.";
    case "succeeded":
      return "The run is finished.";
    case "failed": {
      const failed = failedSteps(run);
      return failed.length > 0
        ? `The run has failed at ${named(failed)}.`
        : "The run has stopped: a message may or may not have arrived.";
    }
    case "cancelled": {
      if (run.cancel_requested) {
        return "The run was cancelled. Steps that had not started did not run.";
      }
      const rejected = rejectedApprovals(run);
      if (rejected.length > 0) {
        return `The run has ended: ${named(rejected)} was rejected, so nothing after it ran.`;
      }
      // An analysis that was cancelled on its own page.
      const stopped = run.steps.filter((step) => step.status === "cancelled");
      return `The run has ended: ${named(stopped)} was cancelled, so nothing after it ran.`;
    }
  }
}

const definitionOf = (run: Run, id: string): WorkflowStep | undefined =>
  run.definition.steps?.find((step) => step.id === id);

const ANSWERS = { yes: "Yes", no: "No" } as const;

/** The outcome of a condition, and where the run went from there. */
export function branchSentence(run: Run, step: StepRun): string | null {
  const branch = step.output?.branch;
  if (!branch) return null;
  const next = run.steps.filter((other) =>
    definitionOf(run, other.step_id)?.needs?.some(
      (need) => need.step === step.step_id && need.branch === branch,
    ),
  );
  return next.length > 0
    ? `Took the ${ANSWERS[branch]} branch: ${named(next)}.`
    : `Took the ${ANSWERS[branch]} branch, which has no step.`;
}

/**
 * Why a queued step waits: the last thing that the log says about it. The page shows the name and
 * the pause next to it, so the words of the log for these two are left out.
 */
export function waitReason(
  step: StepRun,
  events: readonly RunEvent[],
): Pick<RunEvent, "message" | "level"> | null {
  const last = events.findLast((event) => event.step_id === step.step_id);
  if (!last) return null;
  const name = `'${step.name}': `;
  const message = last.message.startsWith(name) ? last.message.slice(name.length) : last.message;
  return { level: last.level, message: message.replace(/ Trying again in \d+ seconds\.$/, "") };
}

/** Why a step was left out. */
export function skipSentence(run: Run, step: StepRun): string {
  if (step.skip_reason === "earlier_step_failed") {
    return "Did not run, because a step before it failed.";
  }
  if (step.skip_reason === "earlier_step_cancelled") {
    return "Did not run, because a step before it was rejected or cancelled.";
  }
  const needs = definitionOf(run, step.step_id)?.needs ?? [];
  for (const need of needs) {
    const before = run.steps.find((other) => other.step_id === need.step);
    const answer = before?.output?.branch;
    if (before && answer && need.branch && answer !== need.branch) {
      return `Did not run, because the answer of “${before.name}” was ${ANSWERS[answer]}.`;
    }
  }
  return "Did not run, because a condition before it went the other way.";
}
