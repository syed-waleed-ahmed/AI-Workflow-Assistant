import type {
  Approval,
  Run,
  RunEvent,
  RunEvents,
  RunSummary,
  StepRun,
  WorkflowSummary,
} from "@/lib/api/types";

export const WORKFLOW_ID = "55555555-5555-4555-8555-555555555555";
export const RUN_ID = "66666666-6666-4666-8666-666666666666";
export const TABLE_ID = "77777777-7777-4777-8777-777777777777";

export function workflowSummary(overrides: Partial<WorkflowSummary> = {}): WorkflowSummary {
  return {
    id: WORKFLOW_ID,
    name: "Weekly sales check",
    description: "Tells sales when revenue drops.",
    revision: 3,
    published_version: 2,
    has_unpublished_changes: false,
    created_at: "2026-12-01T09:00:00Z",
    updated_at: "2026-12-20T09:00:00Z",
    last_run: { id: RUN_ID, status: "succeeded", created_at: "2026-12-30T08:00:00Z" },
    ...overrides,
  };
}

export function runSummary(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    id: RUN_ID,
    workflow_id: WORKFLOW_ID,
    workflow_name: "Weekly sales check",
    version: 2,
    is_test: false,
    trigger: "manual",
    status: "succeeded",
    cancel_requested: false,
    created_at: "2026-12-30T10:00:00Z",
    finished_at: "2026-12-30T10:01:15Z",
    ...overrides,
  };
}

/** A step that is done. Its id is the id of the step with a prefix, so that tests can name it. */
export function stepRun(
  step_id: string,
  type: StepRun["type"],
  overrides: Partial<StepRun> = {},
): StepRun {
  return {
    id: `step-${step_id}`,
    step_id,
    name: step_id.charAt(0).toUpperCase() + step_id.slice(1).replace(/_/g, " "),
    type,
    status: "succeeded",
    attempts: 1,
    available_at: "2026-12-30T10:00:00Z",
    started_at: "2026-12-30T10:00:01Z",
    finished_at: "2026-12-30T10:00:04Z",
    error: null,
    skip_reason: null,
    output: { summary: "" },
    delivery: null,
    data_gone: false,
    ...overrides,
  };
}

const NOT_STARTED = { attempts: 0, started_at: null, finished_at: null, output: null } as const;

/** A step that has not run. */
export function idleStep(
  step_id: string,
  type: StepRun["type"],
  overrides: Partial<StepRun> = {},
): StepRun {
  return stepRun(step_id, type, { status: "pending", ...NOT_STARTED, ...overrides });
}

/** Sales → revenue per month → a big drop? → yes: approval → message; no: nothing. */
export const definition: Run["definition"] = {
  format: 1,
  steps: [
    { id: "sales", name: "Sales", type: "get_data", needs: [], config: { source: "dataset" } },
    {
      id: "revenue",
      name: "Revenue",
      type: "compute",
      needs: [{ step: "sales" }],
      config: { input: "sales", tool: "time_series", args: {} },
    },
    {
      id: "big_drop",
      name: "Big drop",
      type: "condition",
      needs: [{ step: "revenue" }],
      config: {
        check: "value",
        path: "revenue.table[last].change_pct",
        operator: "lt",
        value: -10,
      },
    },
    {
      id: "approve",
      name: "Approve",
      type: "approval",
      needs: [{ step: "big_drop", branch: "yes" }],
      config: { message: "Send the alert?" },
    },
    {
      id: "notify",
      name: "Notify",
      type: "deliver",
      needs: [{ step: "approve" }],
      config: { channel: "webhook", message: "Revenue fell." },
    },
  ],
};

export const salesDone = stepRun("sales", "get_data", {
  output: {
    summary: "'sample_sales.csv': 2,400 rows and 11 columns.",
    values: { rows: 2400, columns: 11 },
    table: {
      columns: ["region", "revenue"],
      rows: [
        ["Europe", 5219.34],
        ["LATAM", 1684.94],
      ],
      total_rows: 2400,
      truncated: true,
    },
    references: { dataset_id: TABLE_ID },
  },
});

export const revenueDone = stepRun("revenue", "compute", {
  output: {
    summary: "Revenue per month (18 periods).",
    values: { last_period: "2025-06", last_value: 680610.51 },
    notes: ["Single months can be noisy."],
  },
});

export const dropFound = stepRun("big_drop", "condition", {
  output: {
    summary: "revenue.table[last].change_pct is -15.75. Is it less than -10? Yes.",
    values: { result: "yes" },
    branch: "yes",
  },
});

export const approvalWaiting = stepRun("approve", "approval", {
  status: "waiting",
  finished_at: null,
  output: {
    summary: "Waiting for an answer.",
    message: "Revenue fell by 15.75%.\nSend the alert?",
  },
});

export function run(steps: StepRun[], overrides: Partial<Run> = {}): Run {
  return { ...runSummary(), definition, steps, ...overrides };
}

/** A run that has got as far as its approval. */
export function waitingRun(overrides: Partial<Run> = {}): Run {
  return run([salesDone, revenueDone, dropFound, approvalWaiting, idleStep("notify", "deliver")], {
    status: "waiting",
    finished_at: null,
    ...overrides,
  });
}

let eventId = 0;

export function runEvent(message: string, overrides: Partial<RunEvent> = {}): RunEvent {
  eventId += 1;
  return {
    id: eventId,
    step_id: null,
    level: "info",
    message,
    created_at: "2026-12-30T10:00:00Z",
    ...overrides,
  };
}

/** What a poll answers while a run is as it is given here: how far the steps are, not their results. */
export function eventsOf(shown: Run, events: RunEvent[] = []): RunEvents {
  return {
    status: shown.status,
    cancel_requested: shown.cancel_requested,
    steps: shown.steps.map(
      ({ id, step_id, status, attempts, available_at, started_at, finished_at }) => ({
        id,
        step_id,
        status,
        attempts,
        available_at,
        started_at,
        finished_at,
      }),
    ),
    events,
  };
}

export function approval(overrides: Partial<Approval> = {}): Approval {
  return {
    id: "step-approve",
    run_id: RUN_ID,
    workflow_id: WORKFLOW_ID,
    workflow_name: "Weekly sales check",
    is_test: false,
    name: "Approve the alert",
    message: "Revenue fell by 15.75%.\nSend the alert?",
    waiting_since: "2026-12-30T10:00:05Z",
    ...overrides,
  };
}
