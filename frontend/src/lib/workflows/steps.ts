import type { StepType, WorkflowDefinition, WorkflowStep } from "@/lib/api/types";
import { stepsBefore } from "./graph";

interface StepInfo {
  label: string;
  description: string;
  /** Start of the ids of such steps. They appear in value paths, so they are short words. */
  id: string;
}

/** The kinds of step, in the order in which a workflow usually uses them. */
export const STEP_INFO: Record<StepType, StepInfo> = {
  get_data: {
    label: "Get data",
    description: "A dataset you uploaded, or a file from the web.",
    id: "data",
  },
  transform: {
    label: "Transform",
    description: "Filter rows, calculate columns, choose columns, or group and sum.",
    id: "table",
  },
  compute: {
    label: "Compute",
    description: "One calculation with exact results, such as revenue per month.",
    id: "result",
  },
  analyse: {
    label: "Analyse",
    description: "The AI analyst answers a question with a report whose figures are checked.",
    id: "analysis",
  },
  condition: {
    label: "Condition",
    description: "Go on one way or the other, depending on a value.",
    id: "check",
  },
  approval: {
    label: "Approval",
    description: "Wait until you approve or reject.",
    id: "approval",
  },
  deliver: {
    label: "Send a message",
    description: "To Slack, a webhook or an email address.",
    id: "message",
  },
};

export const STEP_TYPES = Object.keys(STEP_INFO) as StepType[];

export const stepsOf = (definition: WorkflowDefinition): WorkflowStep[] => definition.steps ?? [];

/** Steps whose table other steps can work on. */
export function hasData(step: WorkflowStep): boolean {
  return step.type === "get_data" || step.type === "transform";
}

/** The step whose table this step works on. */
export function inputOf(step: WorkflowStep): string | null {
  const works = step.type === "transform" || step.type === "compute" || step.type === "analyse";
  return works ? (step.config.input ?? null) : null;
}

function unused(wanted: string, taken: ReadonlySet<string>, join: string): string {
  if (!taken.has(wanted)) return wanted;
  let number = 2;
  while (taken.has(`${wanted}${join}${number}`)) number += 1;
  return `${wanted}${join}${number}`;
}

function emptyConfig(type: StepType, input: string | null) {
  switch (type) {
    case "get_data":
      return { type, config: { source: "dataset", dataset_id: null } } as const;
    case "transform":
      return { type, config: { input, operations: [] } } as const;
    case "compute":
      return { type, config: { input, tool: "", args: {} } } as const;
    case "analyse":
      return { type, config: { input, question: "" } } as const;
    case "condition":
      return {
        type,
        config: { check: "value", path: "", operator: "gt", value: null },
      } as const;
    case "approval":
      return { type, config: { message: "" } } as const;
    case "deliver":
      return { type, config: { channel: "webhook", connection_id: null, message: "" } } as const;
  }
}

/**
 * A new step that follows `after`: after a condition on its `branch`, which is yes unless said
 * otherwise. It gets the data of the nearest step that has some, which is nearly always what is
 * wanted.
 */
export function newStep(
  type: StepType,
  steps: readonly WorkflowStep[],
  after: WorkflowStep | undefined,
  branch: "yes" | "no" = "yes",
): WorkflowStep {
  const needs = after
    ? [{ step: after.id, branch: after.type === "condition" ? branch : null }]
    : [];
  const above = after ? [...stepsBefore(steps, after.id), after] : [];
  const input = above.findLast(hasData)?.id ?? null;
  const info = STEP_INFO[type];
  return {
    id: unused(info.id, new Set(steps.map((step) => step.id)), "_"),
    name: unused(info.label, new Set(steps.map((step) => step.name)), " "),
    needs,
    ...emptyConfig(type, input),
  } as WorkflowStep;
}
