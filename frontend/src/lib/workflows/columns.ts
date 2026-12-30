import type { WorkflowStep } from "@/lib/api/types";

/** Columns of the data steps, or undefined for a source whose columns are not known yet. */
export type SourceColumns = ReadonlyMap<string, readonly string[]>;

/**
 * The columns that a step hands on. They are worked out from the settings, not read from the last
 * run, so a column that was added a moment ago can be chosen at once. Undefined: not known.
 */
export function columnsFrom(
  steps: readonly WorkflowStep[],
  id: string | null | undefined,
  sources: SourceColumns,
  seen: ReadonlySet<string> = new Set(),
): string[] | undefined {
  const step = steps.find((item) => item.id === id);
  if (!step || seen.has(step.id)) return undefined;
  if (step.type === "get_data") return sources.get(step.id)?.slice();
  if (step.type !== "transform") return undefined;
  const start = columnsFrom(steps, step.config.input, sources, new Set([...seen, step.id]));
  return columnsAfter(step, step.config.operations?.length ?? 0, start);
}

/** The columns after the first `count` operations of a transform step. */
export function columnsAfter(
  step: Extract<WorkflowStep, { type: "transform" }>,
  count: number,
  start: readonly string[] | undefined,
): string[] | undefined {
  let columns = start?.slice();
  for (const operation of (step.config.operations ?? []).slice(0, count)) {
    if (operation.op === "calculate") {
      const name = operation.name?.trim();
      if (columns && name && !columns.includes(name)) columns = [...columns, name];
    } else if (operation.op === "select") {
      columns = operation.columns?.slice() ?? [];
    } else if (operation.op === "aggregate") {
      columns = [
        ...(operation.group_by ?? []),
        ...(operation.metrics ?? []).map((metric) => `${metric.agg}_${metric.column}`),
      ];
    }
  }
  return columns;
}
