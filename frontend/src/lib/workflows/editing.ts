import type { Workflow, WorkflowStep } from "@/lib/api/types";
import { draftOf, type Draft } from "./draft-saver";
import { change, redo, startHistory, undo, type History } from "./history";
import { stepsOf } from "./steps";

/** What the builder holds while a workflow is open: its states, and the step whose settings show. */
export interface Editing {
  history: History<Draft>;
  selected: string | null;
}

export type EditingAction =
  | {
      type: "edit";
      update: (draft: Draft) => Draft;
      /** Names what is being typed in, so that a word is one change. Null: a change of its own. */
      field: string | null;
      now: number;
      /** The step to show afterwards. Left out: the one that is shown. */
      select?: string | null;
    }
  | { type: "select"; id: string | null }
  | { type: "undo" }
  | { type: "redo" };

export const startEditing = (workflow: Workflow): Editing => ({
  history: startHistory(draftOf(workflow)),
  selected: null,
});

export const stepsIn = (draft: Draft): WorkflowStep[] => stepsOf(draft.definition);

export const withSteps = (draft: Draft, steps: WorkflowStep[]): Draft => ({
  ...draft,
  definition: { ...draft.definition, steps },
});

/** The draft with one step changed. */
export function withStep(
  draft: Draft,
  id: string,
  update: (step: WorkflowStep) => WorkflowStep,
): Draft {
  return withSteps(
    draft,
    stepsIn(draft).map((step) => (step.id === id ? update(step) : step)),
  );
}

/**
 * The step in which two states of a workflow differ: a step that is new or back first, then one
 * whose settings changed. Null when the steps are the same.
 */
export function changedStep(
  before: readonly WorkflowStep[],
  after: readonly WorkflowStep[],
): string | null {
  const old = new Map(before.map((step) => [step.id, step]));
  const changed = after.filter((step) => old.get(step.id) !== step);
  return (changed.find((step) => !old.has(step.id)) ?? changed[0])?.id ?? null;
}

/** A step that is gone cannot stay selected. */
function showing(history: History<Draft>, wanted: string | null): Editing {
  const there = stepsIn(history.present).some((step) => step.id === wanted);
  return { history, selected: there ? wanted : null };
}

export function editingReducer(state: Editing, action: EditingAction): Editing {
  switch (action.type) {
    case "select":
      return showing(state.history, action.id);
    case "edit": {
      const next = action.update(state.history.present);
      const history = change(state.history, next, action.field, action.now);
      return showing(history, action.select === undefined ? state.selected : action.select);
    }
    case "undo":
    case "redo": {
      const history = action.type === "undo" ? undo(state.history) : redo(state.history);
      if (history === state.history) return state;
      // The step in which something came back is shown, so that the person sees what happened.
      const moved = changedStep(stepsIn(state.history.present), stepsIn(history.present));
      return showing(history, moved ?? state.selected);
    }
  }
}
