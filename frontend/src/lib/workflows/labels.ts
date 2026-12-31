import type { RunStatus } from "@/lib/api/types";

export const RUN_STATUSES: Record<RunStatus, string> = {
  running: "Running",
  waiting: "Waiting",
  succeeded: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** Which of its two forms a workflow names something in. Runs use the published one. */
export function whereUsed(use: { in_draft: boolean; in_published: boolean }): string {
  if (use.in_draft && use.in_published) return "its published version and its draft";
  return use.in_published ? "its published version" : "its draft, which is not published";
}

export function isRunStatus(value: string | null): value is RunStatus {
  return value !== null && Object.hasOwn(RUN_STATUSES, value);
}

/** Which version a run uses. A test runs the draft, which has no number. */
export function versionLabel(run: { version: number | null; is_test: boolean }): string {
  return run.is_test || run.version === null ? "Test" : `Version ${run.version}`;
}

const TRIGGERS: Record<string, string> = {
  manual: "Started by hand",
  test: "Started as a test",
  schedule: "Started by a schedule",
  webhook: "Started by a webhook",
  dataset: "Started by an upload",
};

export function triggerLabel(trigger: string): string {
  return TRIGGERS[trigger] ?? `Started by ${trigger.replace(/_/g, " ")}`;
}
