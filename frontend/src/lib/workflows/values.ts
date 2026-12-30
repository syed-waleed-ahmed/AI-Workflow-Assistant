import type { Scalar, StepOutput, StepType, WorkflowStep } from "@/lib/api/types";
import { stepsBefore } from "./graph";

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
  // Only the first rows are kept. The last one of a longer table is not among them.
  const places =
    table.total_rows > table.rows.length ? (["first"] as const) : (["first", "last"] as const);
  return places.flatMap((place) => {
    const row = place === "first" ? table.rows[0] : table.rows.at(-1);
    return table.columns.flatMap((column, index) =>
      writable(column)
        ? [
            {
              path: `${id}.table[${place}].${column}`,
              label: `${column}, ${place} row`,
              example: (row?.[index] ?? null) as Scalar,
            },
          ]
        : [],
    );
  });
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
