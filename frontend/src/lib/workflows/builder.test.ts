import { describe, expect, it } from "vitest";
import type { Run, StepOutput, StepType, WorkflowStep } from "@/lib/api/types";
import { columnsAfter, columnsFrom } from "./columns";
import {
  ancestorsOf,
  canFollow,
  connect,
  disconnect,
  inOrder,
  insertAfter,
  needLabel,
  placeLabel,
  removeStep,
  stepsBefore,
} from "./graph";
import { change, redo, startHistory, undo } from "./history";
import { inputOf, newStep, STEP_TYPES } from "./steps";
import { describePath, optionAt, outputsOf, pathsIn, usersOf, valueGroups } from "./values";

/** Adds steps one after another, each behind the one before. */
function chain(...types: StepType[]): WorkflowStep[] {
  return types.reduce<WorkflowStep[]>((steps, type) => {
    const after = steps.at(-1);
    return insertAfter(steps, newStep(type, steps, after), after);
  }, []);
}
const ids = (steps: readonly WorkflowStep[]) => steps.map((step) => step.id);
const find = (steps: readonly WorkflowStep[], id: string) => {
  const step = steps.find((item) => item.id === id);
  if (!step) throw new Error(`No step ${id}`);
  return step;
};

describe("new steps", () => {
  it("follow the step before and work on its data", () => {
    const steps = chain("get_data", "compute", "condition", "approval");
    expect(ids(steps)).toEqual(["data", "result", "check", "approval"]);
    expect(find(steps, "result")).toMatchObject({
      needs: [{ step: "data" }],
      config: { input: "data" },
    });
    expect(find(steps, "approval").needs).toEqual([{ step: "check", branch: "yes" }]);
  });

  it("get data past steps that have none, and never repeat an id or a name", () => {
    const steps = chain("get_data", "approval", "analyse", "analyse");
    expect(find(steps, "analysis_2")).toMatchObject({
      name: "Analyse 2",
      config: { input: "data" },
    });
  });

  it("follow the branch of a condition that was asked for", () => {
    const steps = chain("get_data", "condition", "approval");
    const check = find(steps, "check");
    const other = newStep("deliver", steps, check, "no");
    expect(other.needs).toEqual([{ step: "check", branch: "no" }]);
    // The step on the yes branch stays where it is: the new one stands beside it.
    const both = insertAfter(steps, other, check);
    expect(find(both, "approval").needs).toEqual([{ step: "check", branch: "yes" }]);
    // On the same branch it lands between the condition and the step that was there.
    const first = insertAfter(steps, newStep("deliver", steps, check), check);
    expect(find(first, "approval").needs).toEqual([{ step: "message", branch: null }]);
    expect(newStep("deliver", steps, find(steps, "data"), "no").needs).toEqual([
      { step: "data", branch: null },
    ]);
  });

  it("have ids that the API accepts", () => {
    for (const type of STEP_TYPES) {
      expect(newStep(type, [], undefined).id).toMatch(/^[a-z][a-z0-9_]{0,39}$/);
    }
  });

  it("land between two steps of a chain, but beside the branches of a condition", () => {
    const steps = chain("get_data", "compute");
    const data = find(steps, "data");
    const between = insertAfter(steps, newStep("transform", steps, data), data);
    expect(ids(between)).toEqual(["data", "table", "result"]);
    expect(find(between, "result").needs).toEqual([{ step: "table", branch: null }]);

    const check = insertAfter(steps, newStep("condition", steps, data), data);
    expect(find(check, "result").needs).toEqual([{ step: "data", branch: null }]);
  });
});

describe("connections", () => {
  it("give the order in which steps run, whatever the order of the list", () => {
    const steps = chain("get_data", "compute", "condition").toReversed();
    expect(ids(inOrder(steps))).toEqual(["data", "result", "check"]);
    expect(ids(stepsBefore(steps, "check"))).toEqual(["data", "result"]);
  });

  it("leave steps in the order of the list where nothing decides, one step at a time, as the API does", () => {
    // The same case as in the tests of `in_order` in the API: a run numbers its steps with that.
    const [a, b, c, d] = chain("approval", "approval", "approval", "approval");
    const steps = [
      a!,
      { ...c!, needs: [{ step: b!.id }] },
      { ...b!, needs: [{ step: a!.id }] },
      { ...d!, needs: [{ step: a!.id }] },
    ];
    expect(ids(inOrder(steps))).toEqual([a!.id, b!.id, c!.id, d!.id]);
  });

  it("keep every step when some wait for each other in a circle", () => {
    const steps = connect(chain("get_data", "compute", "condition"), "data", {
      step: "check",
      branch: "no",
    });
    expect(ids(inOrder(steps)).toSorted()).toEqual(["check", "data", "result"]);
    expect(ancestorsOf(steps, "data")).toContain("data");
    expect(ids(stepsBefore(steps, "data"))).not.toContain("data");
  });

  it("cannot be made into a circle", () => {
    const steps = chain("get_data", "compute", "condition");
    expect(canFollow(steps, "data", "check")).toBe(false);
    expect(canFollow(steps, "data", "data")).toBe(false);
    expect(canFollow(steps, "check", "data")).toBe(true);
  });

  it("change the branch instead of adding a second one", () => {
    const steps = connect(chain("get_data", "condition", "approval"), "approval", {
      step: "check",
      branch: "no",
    });
    expect(find(steps, "approval").needs).toEqual([{ step: "check", branch: "no" }]);
    expect(needLabel(steps, { step: "check", branch: "no" })).toBe("Condition (no)");
    expect(find(disconnect(steps, "approval", "check"), "approval").needs).toEqual([]);
  });

  it("close the gap when a step is removed, and ask again for the data it gave", () => {
    const steps = removeStep(chain("get_data", "transform", "compute"), "table");
    expect(find(steps, "result")).toMatchObject({
      needs: [{ step: "data" }],
      config: { input: null },
    });
  });

  it("are said in the list only where a step does not follow the one above it", () => {
    let steps = chain("get_data", "condition", "approval");
    const check = find(steps, "check");
    steps = insertAfter(steps, newStep("deliver", steps, check, "no"), check);
    steps = [...steps, newStep("get_data", steps, undefined)];
    steps = connect(steps, "message", { step: "data_2", branch: null });
    const ordered = inOrder(steps);
    const places = Object.fromEntries(
      ordered.map((step, index) => [step.id, placeLabel(steps, ordered, index)]),
    );
    expect(places).toEqual({
      data: null,
      // It follows the step above it, and nothing else.
      check: null,
      // A second step that waits for nothing does not follow the one above it either.
      data_2: "Starts with the run",
      approval: "After Condition (yes)",
      message: "After Condition (no) and Get data 2",
    });
  });
});

describe("values of earlier steps", () => {
  const output = (rows: number, total: number): StepOutput => ({
    summary: "",
    values: { last_value: 12.5 },
    table: {
      columns: ["month", "bad}}name"],
      rows: Array.from({ length: rows }, (_, index) => [`2025-0${index + 1}`, 1]),
      total_rows: total,
      truncated: total > rows,
    },
  });
  const steps = chain("get_data", "compute", "condition");

  it("are named in words, with the value of the last run", () => {
    const groups = valueGroups(steps, "check", new Map([["result", output(3, 3)]]));
    expect(groups.map((group) => group.step.id)).toEqual(["result", "data"]);
    expect(groups[0]?.options).toEqual([
      { path: "result.values.last_value", label: "last value", example: 12.5 },
      { path: "result.table[first].month", label: "month, first row", example: "2025-01" },
      { path: "result.table[last].month", label: "month, last row", example: "2025-03" },
    ]);
    expect(describePath("result.table[last].month", groups)).toBe("Compute: month, last row");
    expect(describePath("gone.values.x", groups)).toBe("gone.values.x");
    // As the API reads a path: without the spaces around it.
    expect(optionAt(" result.values.last_value ", groups)?.example).toBe(12.5);
    expect(optionAt("gone.values.x", groups)).toBeUndefined();
  });

  it("offer no last row when the table was cut off", () => {
    const [group] = valueGroups(steps, "check", new Map([["result", output(3, 90)]]));
    expect(group?.options.map((option) => option.path)).not.toContain("result.table[last].month");
  });

  it("offer the last row of a cut-off table when it was kept", () => {
    const kept = output(3, 90);
    const table = { ...kept.table!, last_row: ["2032-06", 7] };
    const [group] = valueGroups(steps, "check", new Map([["result", { ...kept, table }]]));
    expect(group?.options.slice(1)).toEqual([
      { path: "result.table[first].month", label: "month, first row", example: "2025-01" },
      { path: "result.table[last].month", label: "month, last row", example: "2032-06" },
    ]);
  });

  it("say that a calculation has to run first", () => {
    expect(valueGroups(steps, "check", new Map())[0]).toMatchObject({
      needsRun: true,
      options: [],
    });
    expect(valueGroups(steps, "data", new Map())).toEqual([]);
  });
});

describe("what a step takes from others", () => {
  it("is found in its texts as the API reads them", () => {
    expect(
      pathsIn("Fell by {{ revenue.values.change }} to {{revenue.table[last].total}}."),
    ).toEqual([" revenue.values.change ", "revenue.table[last].total"]);
    expect(pathsIn("An open {{ sales.values.rows and {{ sales.values.columns }}")).toEqual([
      " sales.values.columns ",
    ]);
    expect(pathsIn("No values, only } and {.")).toEqual([]);
  });

  it("names the steps that would miss a step", () => {
    const steps = chain("get_data", "compute", "condition", "approval", "deliver").map((step) => {
      if (step.type === "condition") {
        return { ...step, config: { ...step.config, path: " result.values.total " } };
      }
      if (step.type === "approval") {
        return { ...step, config: { message: "{{ data.values.rows }} rows. Send it?" } };
      }
      if (step.type === "deliver") {
        return {
          ...step,
          config: {
            channel: "email" as const,
            message: "Done.",
            subject: "{{ approval.values.comment }}",
          },
        };
      }
      return step;
    });
    expect(ids(usersOf(steps, "data"))).toEqual(["result", "approval"]);
    expect(ids(usersOf(steps, "result"))).toEqual(["check"]);
    expect(ids(usersOf(steps, "approval"))).toEqual(["message"]);
    expect(usersOf(steps, "message")).toEqual([]);
    expect(inputOf(find(steps, "result"))).toBe("data");
    expect(inputOf(find(steps, "check"))).toBeNull();

    const figures = steps.map((step) =>
      step.type === "condition"
        ? { ...step, config: { check: "figures_checked" as const, step: "data" } }
        : step,
    );
    expect(ids(usersOf(figures, "data"))).toEqual(["result", "check", "approval"]);
  });
});

describe("results of the last run", () => {
  const steps = chain("get_data", "transform", "compute", "approval");
  const done = (id: string, values: StepOutput["values"]): Run["steps"][number] => ({
    id: `run-${id}`,
    step_id: id,
    name: id,
    type: find(steps, id).type,
    status: "succeeded",
    attempts: 1,
    available_at: "2026-12-30T10:00:00Z",
    started_at: "2026-12-30T10:00:00Z",
    finished_at: "2026-12-30T10:00:01Z",
    error: null,
    skip_reason: null,
    output: { summary: "", values },
    data_gone: false,
  });
  const run = (overrides: Partial<Run> = {}): Run => ({
    id: "run",
    workflow_id: "workflow",
    workflow_name: "Weekly",
    version: null,
    is_test: true,
    trigger: "test",
    status: "succeeded",
    cancel_requested: false,
    created_at: "2026-12-30T10:00:00Z",
    finished_at: "2026-12-30T10:00:05Z",
    // As the API stores it: with every setting, also those that the builder leaves out.
    definition: {
      format: 1,
      steps: steps.map((step) =>
        step.type === "get_data" ? { ...step, config: { ...step.config, dataset_id: null } } : step,
      ),
    },
    steps: [done("data", { rows: 12 }), done("table", { rows: 4 }), done("result", { total: 9 })],
    ...overrides,
  });
  const change = (id: string, config: object) =>
    steps.map((step) =>
      step.id === id ? ({ ...step, config: { ...step.config, ...config } } as WorkflowStep) : step,
    );

  it("are used for steps that are as they were", () => {
    expect([...outputsOf(run(), steps).keys()]).toEqual(["data", "table", "result"]);
    expect(outputsOf(run(), steps).get("result")?.values).toEqual({ total: 9 });
    expect(outputsOf(undefined, steps).size).toBe(0);
  });

  it("are not used for a step that changed, nor for the steps that work on its table", () => {
    const other = change("table", { operations: [{ op: "select", columns: ["region"] }] });
    expect([...outputsOf(run(), other).keys()]).toEqual(["data"]);
    expect([...outputsOf(run(), change("result", { tool: "pivot" })).keys()]).toEqual([
      "data",
      "table",
    ]);
    // A step that only waits for the changed one keeps what it had.
    const waiting = change("approval", { message: "Send?" });
    expect([...outputsOf(run(), waiting).keys()]).toEqual(["data", "table", "result"]);
  });

  it("are not used for a step that did not end well, or that is another step by now", () => {
    const failed = run({
      steps: [done("data", { rows: 12 }), { ...done("table", {}), status: "failed", output: null }],
    });
    expect([...outputsOf(failed, steps).keys()]).toEqual(["data"]);
    const renamed = steps.map((step) => (step.id === "result" ? { ...step, id: "other" } : step));
    expect([...outputsOf(run(), renamed).keys()]).toEqual(["data", "table"]);
  });
});

describe("columns", () => {
  const sources = new Map([["data", ["region", "price", "quantity"]]]);

  it("follow from the operations", () => {
    const steps = chain("get_data", "transform").map((step) =>
      step.type === "transform"
        ? {
            ...step,
            config: {
              ...step.config,
              operations: [
                { op: "calculate" as const, name: "total", expression: "price * quantity" },
                {
                  op: "aggregate" as const,
                  group_by: ["region"],
                  metrics: [{ column: "total", agg: "sum" as const }],
                },
              ],
            },
          }
        : step,
    );
    expect(columnsFrom(steps, "table", sources)).toEqual(["region", "rows", "sum_total"]);
    expect(columnsFrom(steps, "table", new Map())).toEqual(["region", "rows", "sum_total"]);
    expect(columnsFrom(steps, "data", new Map())).toBeUndefined();
    const table = steps.find((step) => step.type === "transform");
    expect(table && columnsAfter(table, 1, sources.get("data"))).toEqual([
      "region",
      "price",
      "quantity",
      "total",
    ]);
  });

  it("of groups are named as the server names them, also when a name is taken", () => {
    const steps = chain("get_data", "transform").map((step) =>
      step.type === "transform"
        ? {
            ...step,
            config: {
              ...step.config,
              operations: [
                {
                  op: "aggregate" as const,
                  group_by: ["rows", "sum_price"],
                  metrics: [
                    { column: "price", agg: "sum" as const },
                    { column: "price", agg: "mean" as const },
                  ],
                },
              ],
            },
          }
        : step,
    );
    expect(columnsFrom(steps, "table", sources)).toEqual([
      "rows",
      "sum_price",
      "rows (calculated)",
      "sum_price (calculated)",
      "mean_price",
    ]);
  });
});

describe("undo", () => {
  it("takes back a word at a time, and a new change ends the way forward", () => {
    let history = startHistory("");
    history = change(history, "a", "name", 0);
    history = change(history, "ab", "name", 500);
    history = change(history, "ab c", "name", 5000);
    expect(undo(history).present).toBe("ab");
    expect(undo(undo(history)).present).toBe("");
    expect(redo(undo(history)).present).toBe("ab c");
    expect(change(undo(history), "x", null, 9000).future).toEqual([]);
    expect(undo(startHistory("")).present).toBe("");
  });
});
