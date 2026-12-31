import type { Run, Scalar, StepOutput, StepType, WorkflowStep } from "@/lib/api/types";
import { stepsBefore } from "./graph";
import { inputOf, stepsOf } from "./steps";

/** The values each kind of step always has. A calculation has its own, known after a run. */
const FIXED_VALUES: Record<StepType, readonly (readonly [name: string, label: string])[]> = {
  get_data: [
    ["rows", "Number of rows"],
    ["columns", "Number of columns"],
  ],
  transform: [
    ["rows", "Number of rows"],
    ["columns", "Number of columns"],
  ],
  compute: [],
  analyse: [
    ["title", "Title of the report"],
    ["summary", "Summary of the report"],
    ["figures_checked", "Figures that agree with the results"],
    ["figures_not_checked", "Figures that were not checked"],
    ["figures_mismatch", "Figures that do not agree"],
  ],
  condition: [["result", "Answer of the condition"]],
  approval: [
    ["decided_by", "Who answered"],
    ["comment", "Comment"],
  ],
  deliver: [],
};

export interface ValueOption {
  /** How the API reads it, such as `sales.table[last].revenue`. */
  path: string;
  label: string;
  /** The value of the last run. Undefined when there is none yet. */
  example: Scalar | undefined;
}

export interface ValueGroup {
  step: WorkflowStep;
  options: ValueOption[];
  /** A calculation that has not run yet, so nobody knows its values. */
  needsRun: boolean;
}

/** A path stands between double braces and is trimmed, so these names cannot be written in one. */
const writable = (name: string) => name.trim() === name && name !== "" && !/[{}\r\n]/.test(name);

function tableOptions(id: string, output: StepOutput | undefined): ValueOption[] {
  const table = output?.table;
  if (!table || table.rows.length === 0) return [];
  // Of a longer table only the first rows are kept, and its last row where the API had the whole
  // table at hand. Without that row, the API refuses "last" as well.
  const cut = table.total_rows > table.rows.length;
  const last = cut ? table.last_row : table.rows.at(-1);
  const places: (readonly ["first" | "last", readonly Scalar[]])[] = [
    ["first", table.rows[0] ?? []],
  ];
  if (last) places.push(["last", last]);
  return places.flatMap(([place, row]) =>
    table.columns.flatMap((column, index) =>
      writable(column)
        ? [
            {
              path: `${id}.table[${place}].${column}`,
              label: `${column}, ${place} row`,
              example: (row[index] ?? null) as Scalar,
            },
          ]
        : [],
    ),
  );
}

function valuesOf(step: WorkflowStep, output: StepOutput | undefined): ValueOption[] {
  const known = output?.values ?? {};
  const fixed = FIXED_VALUES[step.type];
  const names = new Map(fixed);
  for (const name of Object.keys(known)) {
    if (!names.has(name) && writable(name)) names.set(name, name.replaceAll("_", " "));
  }
  return [...names].map(([name, label]) => ({
    path: `${step.id}.values.${name}`,
    label,
    example: known[name],
  }));
}

/** What the step `id` can use: the values of every step that ends before it, nearest first. */
export function valueGroups(
  steps: readonly WorkflowStep[],
  id: string,
  outputs: ReadonlyMap<string, StepOutput>,
): ValueGroup[] {
  return stepsBefore(steps, id)
    .toReversed()
    .flatMap((step) => {
      const output = outputs.get(step.id);
      const options = [...valuesOf(step, output), ...tableOptions(step.id, output)];
      const needsRun = step.type === "compute" && !output;
      return options.length > 0 || needsRun ? [{ step, options, needsRun }] : [];
    });
}

/** The path in words, "Revenue per month: change_pct, last row", or the path when it is unknown. */
export function describePath(path: string, groups: readonly ValueGroup[]): string {
  for (const { step, options } of groups) {
    const option = options.find((item) => item.path === path.trim());
    if (option) return `${step.name}: ${option.label}`;
  }
  return path;
}

/** The value that a path names, when it is one of those on offer. */
export function optionAt(path: string, groups: readonly ValueGroup[]): ValueOption | undefined {
  return groups.flatMap((group) => group.options).find((option) => option.path === path.trim());
}

/** The paths between `{{` and `}}` in a text, as they are written. An open `{{` has none. */
export function pathsIn(text: string): string[] {
  const paths: string[] = [];
  let position = 0;
  for (;;) {
    const start = text.indexOf("{{", position);
    if (start === -1) return paths;
    const end = text.indexOf("}}", start + 2);
    const inside = end === -1 ? "" : text.slice(start + 2, end);
    if (end === -1 || inside.includes("{{")) {
      position = start + 2;
    } else {
      paths.push(inside);
      position = end + 2;
    }
  }
}

/** The texts of a step in which values are filled in. */
export function textsOf(step: WorkflowStep): string[] {
  if (step.type === "approval") return [step.config.message];
  if (step.type !== "deliver") return [];
  return step.config.channel === "email"
    ? [step.config.subject, step.config.message]
    : [step.config.message];
}

/** The id of the step that a path reads from: `sales` in `sales.table[last].revenue`. */
export const stepOfPath = (path: string): string => path.trim().split(".", 1)[0] ?? "";

/** The steps that the step takes something from: the table it works on, and the values it reads. */
function sourcesOf(step: WorkflowStep): Set<string> {
  const sources = new Set(textsOf(step).flatMap(pathsIn).map(stepOfPath));
  const input = inputOf(step);
  if (input) sources.add(input);
  if (step.type === "condition") {
    const read = step.config.check === "value" ? stepOfPath(step.config.path) : step.config.step;
    if (read) sources.add(read);
  }
  return sources;
}

/** The steps that work on the table of `id` or read one of its values. */
export function usersOf(steps: readonly WorkflowStep[], id: string): WorkflowStep[] {
  return steps.filter((step) => step.id !== id && sourcesOf(step).has(id));
}

/** Whether two settings are the same. What is not set counts as null, as the API stores it. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || a === undefined || b === null || b === undefined) {
    return (a ?? null) === (b ?? null);
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => same(item, b[index]));
  }
  if (typeof a !== "object" || typeof b !== "object") return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) =>
    same(left[key], right[key]),
  );
}

/**
 * The results of a run that still say something about the steps as they are now: those of steps
 * whose settings have not changed since, and whose table comes from steps that have not changed
 * either. A value of the old calculation beside the name of a new one would mislead.
 */
export function outputsOf(
  run: Run | undefined,
  steps: readonly WorkflowStep[],
): Map<string, StepOutput> {
  const outputs = new Map<string, StepOutput>();
  if (!run) return outputs;
  const now = new Map(steps.map((step) => [step.id, step]));
  const then = new Map(stepsOf(run.definition).map((step) => [step.id, step]));
  const unchanged = (id: string, seen: ReadonlySet<string> = new Set()): boolean => {
    const step = now.get(id);
    const before = then.get(id);
    if (!step || !before || seen.has(id)) return false;
    if (step.type !== before.type || !same(step.config, before.config)) return false;
    const input = inputOf(step);
    return input === null || unchanged(input, new Set([...seen, id]));
  };
  for (const { step_id: id, status, output } of run.steps) {
    if (status === "succeeded" && output && unchanged(id)) outputs.set(id, output);
  }
  return outputs;
}
