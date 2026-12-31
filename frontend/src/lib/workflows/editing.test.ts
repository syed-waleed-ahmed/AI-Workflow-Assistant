import { describe, expect, it } from "vitest";
import type { StepType, Workflow, WorkflowStep } from "@/lib/api/types";
import {
  changedStep,
  editingReducer,
  startEditing,
  stepsIn,
  withStep,
  withSteps,
  type Editing,
  type EditingAction,
} from "./editing";
import { inOrder, insertAfter, placeLabel, removeStep } from "./graph";
import { newStep } from "./steps";

const workflow: Workflow = {
  id: "55555555-5555-4555-8555-555555555555",
  name: "Weekly check",
  description: "",
  revision: 4,
  published_version: null,
  has_unpublished_changes: true,
  created_at: "2026-12-30T10:00:00Z",
  updated_at: "2026-12-30T10:00:00Z",
  last_run: null,
  definition: { format: 1, steps: [] },
  problems: { errors: [], warnings: [] },
};

/** Adds a step after the last one and shows it, as the builder does. */
function add(type: StepType, now: number): EditingAction {
  let added: WorkflowStep | undefined;
  return {
    type: "edit",
    field: null,
    now,
    update: (draft) => {
      const steps = stepsIn(draft);
      added = newStep(type, steps, inOrder(steps).at(-1));
      return withSteps(draft, insertAfter(steps, added, inOrder(steps).at(-1)));
    },
    get select() {
      return added?.id ?? null;
    },
  };
}
const run = (...actions: EditingAction[]): Editing =>
  actions.reduce(editingReducer, startEditing(workflow));
const ids = (state: Editing) => stepsIn(state.history.present).map((step) => step.id);

describe("editing a workflow", () => {
  it("starts with the saved draft and no step open", () => {
    const state = startEditing(workflow);
    expect(state.selected).toBeNull();
    expect(state.history.present).toEqual({
      name: "Weekly check",
      description: "",
      definition: workflow.definition,
    });
  });

  it("shows the step that an edit asks for, and keeps the one that is open otherwise", () => {
    const state = run(add("get_data", 0), add("compute", 10), { type: "select", id: "data" });
    expect(ids(state)).toEqual(["data", "result"]);
    expect(state.selected).toBe("data");
    const renamed = editingReducer(state, {
      type: "edit",
      field: "result.name",
      now: 20,
      update: (draft) => withStep(draft, "result", (step) => ({ ...step, name: "Totals" })),
    });
    expect(renamed.selected).toBe("data");
    expect(stepsIn(renamed.history.present)[1]?.name).toBe("Totals");
  });

  it("never keeps a step open that is gone", () => {
    const state = run(add("get_data", 0), add("compute", 10));
    expect(state.selected).toBe("result");
    const removed = editingReducer(state, {
      type: "edit",
      field: null,
      now: 20,
      update: (draft) => withSteps(draft, removeStep(stepsIn(draft), "result")),
    });
    expect(removed.selected).toBeNull();
    expect(editingReducer(removed, { type: "select", id: "nowhere" }).selected).toBeNull();
  });

  it("takes a change back and shows the step in which it was made", () => {
    const state = run(add("get_data", 0), add("compute", 10), add("approval", 20), {
      type: "edit",
      field: null,
      now: 30,
      update: (draft) => withSteps(draft, removeStep(stepsIn(draft), "result")),
      select: "approval",
    });
    expect(ids(state)).toEqual(["data", "approval"]);
    const back = editingReducer(state, { type: "undo" });
    expect(ids(back)).toEqual(["data", "result", "approval"]);
    expect(back.selected).toBe("result");
    const again = editingReducer(back, { type: "redo" });
    expect(ids(again)).toEqual(["data", "approval"]);
    // The step that follows the removed one changed: it waits for another step now.
    expect(again.selected).toBe("approval");
  });

  it("does nothing when there is nothing to take back or to do again", () => {
    const state = startEditing(workflow);
    expect(editingReducer(state, { type: "undo" })).toBe(state);
    expect(editingReducer(state, { type: "redo" })).toBe(state);
  });

  it("counts quick changes of one field as one", () => {
    const type = (name: string, now: number): EditingAction => ({
      type: "edit",
      field: "name",
      now,
      update: (draft) => ({ ...draft, name }),
    });
    const state = run(type("W", 0), type("We", 200), type("Wee", 400));
    expect(state.history.past).toHaveLength(1);
    expect(editingReducer(state, { type: "undo" }).history.present.name).toBe("Weekly check");
  });
});

describe("the step that differs", () => {
  const steps = stepsIn(run(add("get_data", 0), add("compute", 10)).history.present);

  it("is the new one, or the one whose settings changed", () => {
    const more = insertAfter(steps, newStep("approval", steps, steps[1]), steps[1]);
    expect(changedStep(steps, more)).toBe("approval");
    const other = steps.map((step) => (step.id === "data" ? { ...step, name: "Sales" } : step));
    expect(changedStep(steps, other)).toBe("data");
    expect(changedStep(steps, steps)).toBeNull();
    expect(changedStep(steps, [])).toBeNull();
  });
});

describe("where a step stands in the list", () => {
  it("is said only when it does not follow the step above", () => {
    const state = run(add("get_data", 0), add("condition", 10), add("approval", 20));
    const steps = stepsIn(state.history.present);
    const check = steps.find((step) => step.id === "check");
    const other = insertAfter(steps, newStep("deliver", steps, check, "no"), check);
    const alone = [...other, newStep("get_data", other, undefined)];
    const ordered = inOrder(alone);
    expect(ordered.map((step) => step.id)).toEqual([
      "data",
      "check",
      "message",
      "approval",
      "data_2",
    ]);
    expect(ordered.map((_, index) => placeLabel(alone, ordered, index))).toEqual([
      null,
      null,
      "After Condition (no)",
      "After Condition (yes)",
      "Starts with the run",
    ]);
    expect(placeLabel(alone, ordered, 9)).toBeNull();
  });

  it("names every step that it waits for", () => {
    const state = run(add("get_data", 0), add("get_data", 10), add("compute", 20));
    const steps = stepsIn(state.history.present).map((step) =>
      step.id === "result" ? { ...step, needs: [{ step: "data" }, { step: "data_2" }] } : step,
    );
    expect(placeLabel(steps, inOrder(steps), 2)).toBe("After Get data and Get data 2");
  });
});
