import { describe, expect, it } from "vitest";
import type { StepOutput, StepType, WorkflowStep } from "@/lib/api/types";
import { columnsFrom } from "./columns";
import {
  ancestorsOf,
  canFollow,
  connect,
  disconnect,
  inOrder,
  insertAfter,
  needLabel,
  removeStep,
  stepsBefore,
} from "./graph";
import { change, redo, startHistory, undo } from "./history";
import { newStep, STEP_TYPES } from "./steps";
import { describePath, valueGroups } from "./values";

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
  });

  it("offer no last row when the table was cut off", () => {
    const [group] = valueGroups(steps, "check", new Map([["result", output(3, 90)]]));
    expect(group?.options.map((option) => option.path)).not.toContain("result.table[last].month");
  });

  it("say that a calculation has to run first", () => {
    expect(valueGroups(steps, "check", new Map())[0]).toMatchObject({
      needsRun: true,
      options: [],
    });
    expect(valueGroups(steps, "data", new Map())).toEqual([]);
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
    expect(columnsFrom(steps, "table", sources)).toEqual(["region", "sum_total"]);
    expect(columnsFrom(steps, "table", new Map())).toEqual(["region", "sum_total"]);
    expect(columnsFrom(steps, "data", new Map())).toBeUndefined();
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
