import type { Run, RunEvent, RunEvents, RunStatus, StepProgress } from "@/lib/api/types";

/** The most events one request returns. A full page means that there may be more. */
export const EVENTS_PAGE = 200;

/** What the polls of a run have reported so far. */
export interface RunProgress {
  status: RunStatus;
  cancelRequested: boolean;
  steps: StepProgress[];
  events: RunEvent[];
  /** Highest event id seen; sent as `after` on the next poll. */
  lastId: number;
}

export function mergeRunEvents(
  previous: RunProgress | undefined,
  response: RunEvents,
): RunProgress {
  const lastId = previous?.lastId ?? 0;
  const fresh = response.events.filter((event) => event.id > lastId);
  const known = previous?.events ?? [];
  return {
    status: response.status,
    cancelRequested: response.cancel_requested,
    steps: response.steps,
    events: fresh.length > 0 ? [...known, ...fresh] : known,
    lastId: fresh.at(-1)?.id ?? lastId,
  };
}

/** How far the steps are, as a text that changes whenever a step starts, ends or is retried. */
function stateOf(steps: readonly StepProgress[]): string {
  return steps.map((step) => `${step.id}:${step.status}:${step.attempts}`).join();
}

/** Whether the steps got further than when `run` was read, so its results are out of date. */
export function hasMoved(run: Run, progress: RunProgress): boolean {
  return (
    run.status !== progress.status ||
    run.cancel_requested !== progress.cancelRequested ||
    stateOf(run.steps) !== stateOf(progress.steps)
  );
}

/** The run with the newest state of each step, which the polls know before the results are read. */
export function withProgress(run: Run, progress: RunProgress | undefined): Run {
  if (!progress) return run;
  const newest = new Map(progress.steps.map((step) => [step.id, step]));
  return {
    ...run,
    status: progress.status,
    cancel_requested: progress.cancelRequested,
    steps: run.steps.map((step) => ({ ...step, ...newest.get(step.id) })),
  };
}
