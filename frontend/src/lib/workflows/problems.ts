import type { Problem, ToolForm, WorkflowProblems, WorkflowStep } from "@/lib/api/types";
import { needsOf } from "./graph";

/** A problem of the saved draft. An error stops the workflow from being published. */
export interface Listed {
  problem: Problem;
  level: "error" | "warning";
}

/** All problems, errors first. */
export function listProblems(problems: WorkflowProblems | undefined): Listed[] {
  return [
    ...(problems?.errors ?? []).map((problem) => ({ problem, level: "error" as const })),
    ...(problems?.warnings ?? []).map((problem) => ({ problem, level: "warning" as const })),
  ];
}

export interface ProblemCount {
  errors: number;
  warnings: number;
}

/** How many problems each step has, by its id. */
export function countProblems(problems: readonly Listed[]): Map<string, ProblemCount> {
  const counts = new Map<string, ProblemCount>();
  for (const { problem, level } of problems) {
    if (!problem.step) continue;
    const count = counts.get(problem.step) ?? { errors: 0, warnings: 0 };
    counts.set(problem.step, {
      errors: count.errors + (level === "error" ? 1 : 0),
      warnings: count.warnings + (level === "warning" ? 1 : 0),
    });
  }
  return counts;
}

const rows = (place: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${place}[${index}]`);

const listLength = (value: unknown) => (Array.isArray(value) ? value.length : 0);

/**
 * The places of a step's form at which a problem can be shown, written as the API writes the
 * field of a problem. `tool` is the calculation of a compute step, when it is known.
 */
export function placesOf(step: WorkflowStep, tool?: ToolForm): string[] {
  const places = ["needs", ...rows("needs", needsOf(step).length)];
  switch (step.type) {
    case "get_data": {
      const fields = {
        dataset: ["dataset_id"],
        newest_dataset: ["name"],
        url: ["url", "connection_id", "sheet"],
        postgresql: ["connection_id", "sql"],
      }[step.config.source];
      return [...places, ...fields.map((field) => `config.${field}`)];
    }
    case "transform": {
      places.push("config.input", "config.operations");
      (step.config.operations ?? []).forEach((operation, index) => {
        const place = `config.operations[${index}]`;
        places.push(place);
        if (operation.op === "filter") {
          places.push(`${place}.filters`);
          places.push(...rows(`${place}.filters`, operation.filters?.length ?? 0));
        } else if (operation.op === "calculate") {
          places.push(`${place}.name`, `${place}.expression`);
        } else if (operation.op === "select") {
          places.push(`${place}.columns`);
        } else {
          places.push(`${place}.group_by`, `${place}.metrics`);
        }
      });
      return places;
    }
    case "compute": {
      places.push("config.input", "config.tool", "config.args");
      for (const field of tool?.fields ?? []) {
        const place = `config.args.${field.name}`;
        places.push(place);
        if (field.kind === "filters" || field.kind === "metrics" || field.kind === "calculations") {
          places.push(...rows(place, listLength(step.config.args?.[field.name])));
        }
      }
      return places;
    }
    case "analyse":
      return [...places, "config.input", "config.question", "config.setup_id"];
    case "condition":
      return step.config.check === "value"
        ? [...places, "config.path", "config.value"]
        : [...places, "config.step"];
    case "approval":
      return [...places, "config.message"];
    case "deliver":
      return step.config.channel === "email"
        ? [...places, "config.connection_id", "config.subject", "config.message"]
        : [...places, "config.connection_id", "config.message"];
  }
}

/** The place for problems that belong to no field of the form: the top of it. */
export const TOP = "";

/**
 * The place of the form at which a problem is shown: the one that names its field most exactly.
 * A problem inside a part that the form shows as one field belongs to that field, and one that
 * fits nowhere stands at the top, so that none is ever left out.
 */
export function placeOf(field: string | null | undefined, places: readonly string[]): string {
  let best = TOP;
  for (const place of places) {
    const inside =
      field === place || field?.startsWith(`${place}.`) || field?.startsWith(`${place}[`);
    if (inside && place.length > best.length) best = place;
  }
  return best;
}

/** The problems of one step, sorted by the place of its form at which they are shown. */
export function problemsByPlace(
  problems: readonly Listed[],
  step: WorkflowStep,
  tool?: ToolForm,
): Map<string, Listed[]> {
  const places = placesOf(step, tool);
  const sorted = new Map<string, Listed[]>();
  for (const listed of problems) {
    if (listed.problem.step !== step.id) continue;
    const place = placeOf(listed.problem.field, places);
    sorted.set(place, [...(sorted.get(place) ?? []), listed]);
  }
  return sorted;
}
