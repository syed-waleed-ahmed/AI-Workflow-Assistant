import type { RunStatus, StepType } from "@/lib/api/types";

/** What each type of step is called, in the words that the messages of the API use. */
export const STEP_TYPES: Record<StepType, string> = {
  get_data: "Get data",
  transform: "Transform",
  compute: "Compute",
  analyse: "Analyse",
  condition: "Condition",
  approval: "Approval",
  deliver: "Deliver",
};

export const RUN_STATUSES: Record<RunStatus, string> = {
  running: "Running",
  waiting: "Waiting",
  succeeded: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

export function isRunStatus(value: string | null): value is RunStatus {
  return value !== null && Object.hasOwn(RUN_STATUSES, value);
}

/** Which version a run uses. A test runs the draft, which has no number. */
export function versionLabel(run: { version: number | null; is_test: boolean }): string {
  return run.is_test || run.version === null ? "Test" : `Version ${run.version}`;
}

const TRIGGERS: Record<string, string> = { manual: "Started by hand", test: "Started as a test" };

export function triggerLabel(trigger: string): string {
  return TRIGGERS[trigger] ?? `Started by ${trigger.replace(/_/g, " ")}`;
}
