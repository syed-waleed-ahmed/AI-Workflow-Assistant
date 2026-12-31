import type { FilterCondition, GroupMetric, Scalar, StepOf } from "@/lib/api/types";

/* What the forms of the builder show and store: operators in words, and the values that go with
 * them in the shape that the API reads. Settings may have been written by hand or by a program,
 * so nothing here trusts their shape. */

type FilterOp = FilterCondition["op"];
/** How many values an operator compares with. */
export type Takes = "none" | "one" | "two" | "many";

export const FILTER_OPS: readonly { op: FilterOp; label: string; takes: Takes }[] = [
  { op: "eq", label: "is equal to", takes: "one" },
  { op: "ne", label: "is different from", takes: "one" },
  { op: "gt", label: "is greater than", takes: "one" },
  { op: "gte", label: "is greater than or equal to", takes: "one" },
  { op: "lt", label: "is less than", takes: "one" },
  { op: "lte", label: "is less than or equal to", takes: "one" },
  { op: "between", label: "is between", takes: "two" },
  { op: "in", label: "is one of", takes: "many" },
  { op: "not_in", label: "is none of", takes: "many" },
  { op: "contains", label: "contains", takes: "one" },
  { op: "starts_with", label: "starts with", takes: "one" },
  { op: "ends_with", label: "ends with", takes: "one" },
  { op: "is_null", label: "is empty", takes: "none" },
  { op: "not_null", label: "is not empty", takes: "none" },
];

export const takesOf = (op: string): Takes =>
  FILTER_OPS.find((item) => item.op === op)?.takes ?? "one";

type ConditionOperator = Extract<StepOf<"condition">["config"], { check: "value" }>["operator"];

/** The comparisons of a condition, in the words that the page of a run uses for them. */
export const CONDITION_OPERATORS: readonly { operator: ConditionOperator; label: string }[] = [
  { operator: "eq", label: "is equal to" },
  { operator: "ne", label: "is different from" },
  { operator: "gt", label: "is greater than" },
  { operator: "gte", label: "is greater than or equal to" },
  { operator: "lt", label: "is less than" },
  { operator: "lte", label: "is less than or equal to" },
  { operator: "is_empty", label: "is empty" },
];

export const AGGREGATIONS: Record<GroupMetric["agg"], string> = {
  sum: "Sum",
  mean: "Average",
  median: "Median",
  min: "Smallest value",
  max: "Largest value",
  count: "Number of values",
  nunique: "Number of different values",
  std: "Standard deviation",
};

/** A choice in words where there are words for it, and as the API names it otherwise. */
export const choiceLabel = (option: string): string =>
  Object.hasOwn(AGGREGATIONS, option) ? AGGREGATIONS[option as GroupMetric["agg"]] : option;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const textOf = (value: unknown): string =>
  typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);

const rowsOf = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.map((item) => (isRecord(item) ? item : {})) : [];

/** A list of names, such as columns. */
export const namesOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(textOf) : [];

export function filtersOf(value: unknown): FilterCondition[] {
  return rowsOf(value).map((row) => ({
    ...row,
    column: textOf(row.column),
    op: (textOf(row.op) || "eq") as FilterOp,
    value: (row.value ?? null) as FilterCondition["value"],
  }));
}

export function metricsOf(value: unknown): GroupMetric[] {
  return rowsOf(value).map((row) => ({
    ...row,
    column: textOf(row.column),
    agg: (textOf(row.agg) || "sum") as GroupMetric["agg"],
  }));
}

/** A column that is calculated before a calculation runs. */
export interface Calculation {
  name: string;
  expression: string;
}

export function calculationsOf(value: unknown): Calculation[] {
  return rowsOf(value).map((row) => ({
    ...row,
    name: textOf(row.name),
    expression: textOf(row.expression),
  }));
}

/** The values of a filter as texts: one for most operators, two for "between", any number for a list. */
export function filterTexts(value: FilterCondition["value"] | undefined): string[] {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value.map(textOf) : [textOf(value)];
}

/**
 * What a filter compares with, from the texts of its fields. The API reads a text as a number or
 * a date where the column holds those. Null when something is missing, so that the API asks for it.
 */
export function filterValue(op: string, texts: readonly string[]): FilterCondition["value"] {
  const filled = texts.filter((text) => text !== "");
  switch (takesOf(op)) {
    case "none":
      return null;
    case "many":
      return filled.length > 0 ? filled : null;
    case "two":
      return texts.length === 2 && filled.length === 2 ? [...texts] : null;
    case "one":
      return filled[0] ?? null;
  }
}

/** The value of a filter after its operator changed, as far as it still fits. */
export function filterValueFor(
  op: string,
  value: FilterCondition["value"] | undefined,
): FilterCondition["value"] {
  const texts = filterTexts(value);
  return filterValue(op, takesOf(op) === "one" ? texts.slice(0, 1) : texts);
}

const ORDER = new Set(["gt", "gte", "lt", "lte"]);

/** What a condition compares with, as the text of its field. */
export const constantText = (value: Scalar | undefined): string => textOf(value);

/**
 * What a condition compares with, from the text of its field. "Greater" and "less" need a number,
 * so a text that is one becomes one. Anything else stays as it is written.
 */
export function constantFor(operator: string, text: string): Scalar {
  if (operator === "is_empty" || text.trim() === "") return null;
  const number = Number(text);
  return ORDER.has(operator) && Number.isFinite(number) ? number : text;
}
