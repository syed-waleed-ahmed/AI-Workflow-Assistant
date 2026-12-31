import { describe, expect, it } from "vitest";
import type { Problem, StepOf, ToolForm, WorkflowStep } from "@/lib/api/types";
import {
  countProblems,
  listProblems,
  placeOf,
  placesOf,
  problemsByPlace,
  TOP,
  type Listed,
} from "./problems";

const problem = (step: string | null, field: string | null, message = "Wrong."): Problem => ({
  code: "missing_setting",
  step,
  field,
  message,
});
const errors = (...problems: Problem[]): Listed[] => listProblems({ errors: problems });

const transform: StepOf<"transform"> = {
  id: "table",
  name: "Europe only",
  type: "transform",
  needs: [{ step: "data" }],
  config: {
    input: "data",
    operations: [
      { op: "filter", filters: [{ column: "region", op: "eq", value: "Europe" }] },
      { op: "aggregate", group_by: ["region"], metrics: [] },
    ],
  },
};

const tool: ToolForm = {
  name: "aggregate",
  title: "Totals and rankings",
  description: "",
  fields: [
    {
      name: "metrics",
      label: "What to calculate",
      kind: "metrics",
      required: true,
      help: "",
      options: [],
      default: null,
    },
    {
      name: "top_n",
      label: "Rows to keep",
      kind: "number",
      required: false,
      help: "",
      options: [],
      default: 20,
    },
  ],
};
const compute: StepOf<"compute"> = {
  id: "result",
  name: "Totals",
  type: "compute",
  needs: [],
  config: { input: "data", tool: "aggregate", args: { metrics: [{ column: "", agg: "sum" }] } },
};

describe("problems", () => {
  it("are listed with errors first, and counted for each step", () => {
    const listed = listProblems({
      errors: [problem("table", "config.input"), problem(null, null)],
      warnings: [problem("table", "needs"), problem("notify", "needs")],
    });
    expect(listed.map((item) => item.level)).toEqual(["error", "error", "warning", "warning"]);
    expect(Object.fromEntries(countProblems(listed))).toEqual({
      table: { errors: 1, warnings: 1 },
      notify: { errors: 0, warnings: 1 },
    });
    expect(listProblems(undefined)).toEqual([]);
  });

  it("stand at the field that names them most exactly", () => {
    const places = placesOf(transform);
    expect(placeOf("config.operations[0].filters[0]", places)).toBe(
      "config.operations[0].filters[0]",
    );
    expect(placeOf("config.operations[0].filters", places)).toBe("config.operations[0].filters");
    expect(placeOf("config.operations[1].metrics", places)).toBe("config.operations[1].metrics");
    expect(placeOf("config.operations", places)).toBe("config.operations");
    expect(placeOf("needs[0].branch", places)).toBe("needs[0]");
    expect(placeOf("needs", places)).toBe("needs");
  });

  it("stand at the nearest part of the form when their own field is not shown", () => {
    const places = placesOf(transform);
    // A row that was removed since the draft was saved, and a part that no form knows.
    expect(placeOf("config.operations[0].filters[4]", places)).toBe("config.operations[0].filters");
    expect(placeOf("config.operations[7].name", places)).toBe("config.operations");
    expect(placeOf("config.operations[1].metrics[2].column", places)).toBe(
      "config.operations[1].metrics",
    );
    // A name that only starts like a place is another field.
    expect(placeOf("config.inputs", places)).toBe(TOP);
    expect(placeOf("config.something_new", places)).toBe(TOP);
    expect(placeOf(null, places)).toBe(TOP);
    expect(placeOf(undefined, places)).toBe(TOP);
  });

  it("of a calculation stand at its fields and at the rows of its lists", () => {
    const places = placesOf(compute, tool);
    expect(placeOf("config.args.metrics[0].column", places)).toBe("config.args.metrics[0]");
    expect(placeOf("config.args.metrics", places)).toBe("config.args.metrics");
    expect(placeOf("config.args.top_n", places)).toBe("config.args.top_n");
    expect(placeOf("config.args.unknown", places)).toBe("config.args");
    // Before the calculations are loaded, everything about them stands at the calculation.
    expect(placeOf("config.args.top_n", placesOf(compute))).toBe("config.args");
  });

  it("of a step are all shown, each exactly once", () => {
    const mine = [
      problem("table", "config.input", "one"),
      problem("table", "config.operations[1].group_by", "two"),
      problem("table", "config.nowhere", "three"),
      problem("table", null, "four"),
    ];
    const sorted = problemsByPlace(errors(...mine, problem("other", "config.input")), transform);
    const shown = [...sorted.values()].flat().map((item) => item.problem.message);
    expect(shown.toSorted()).toEqual(["four", "one", "three", "two"]);
    expect(sorted.get(TOP)?.map((item) => item.problem.message)).toEqual(["three", "four"]);
  });

  it("have a place in the form of every kind of step", () => {
    const steps: WorkflowStep[] = [
      { id: "a", name: "A", type: "get_data", config: { source: "dataset" } },
      { id: "b", name: "B", type: "get_data", config: { source: "newest_dataset", name: "" } },
      { id: "c", name: "C", type: "get_data", config: { source: "url", url: "", sheet: "" } },
      { id: "d", name: "D", type: "get_data", config: { source: "postgresql", sql: "" } },
      { id: "e", name: "E", type: "analyse", config: { question: "" } },
      { id: "f", name: "F", type: "condition", config: { check: "figures_checked" } },
      {
        id: "g",
        name: "G",
        type: "condition",
        config: { check: "value", path: "", operator: "eq" },
      },
      { id: "h", name: "H", type: "approval", config: { message: "" } },
      { id: "i", name: "I", type: "deliver", config: { channel: "slack", message: "" } },
      {
        id: "j",
        name: "J",
        type: "deliver",
        config: { channel: "email", message: "", subject: "" },
      },
    ];
    const fields = [
      ["config.dataset_id"],
      ["config.name"],
      ["config.url", "config.connection_id"],
      ["config.connection_id", "config.sql"],
      ["config.input", "config.question", "config.setup_id"],
      ["config.step"],
      ["config.path", "config.value"],
      ["config.message"],
      ["config.connection_id", "config.message"],
      ["config.subject", "config.message"],
    ];
    steps.forEach((step, index) => {
      for (const field of fields[index] ?? []) {
        expect(placeOf(field, placesOf(step)), `${step.id} ${field}`).toBe(field);
      }
    });
  });
});
