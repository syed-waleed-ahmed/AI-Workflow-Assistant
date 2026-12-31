import type { WorkflowStep } from "@/lib/api/types";
import { compareWithDraft, sameValue } from "./versions";

export interface ProposedChange {
  kind: "new" | "changed" | "removed";
  /** The step as the proposal has it. For a step it removes: as the draft has it. */
  step: WorkflowStep;
  /** For a changed step: which parts of it are different. */
  parts: string[];
}

/** The parts of a step that a proposal changes, in words. */
function changedParts(before: WorkflowStep, after: WorkflowStep): string[] {
  const parts: string[] = [];
  if (before.name !== after.name) parts.push("its name");
  if (before.type !== after.type) parts.push("its kind");
  if (!sameValue(before.needs, after.needs)) parts.push("what it runs after");
  if (!sameValue(before.config, after.config)) parts.push("its settings");
  return parts;
}

/**
 * What taking a proposal does to the draft as it is now: the steps it adds and changes, in the
 * order of the proposal, then the steps of the draft that it does not have.
 *
 * The comparison is with the draft of this moment and not with the one the assistant was asked
 * about, because taking a proposal replaces the steps that are there now.
 */
export function changesOf(
  proposal: readonly WorkflowStep[],
  draft: readonly WorkflowStep[],
): ProposedChange[] {
  const { changed, missing, added } = compareWithDraft(proposal, draft);
  const now = new Map(draft.map((step) => [step.id, step]));
  const changes: ProposedChange[] = [];
  for (const step of proposal) {
    if (missing.has(step.id)) changes.push({ kind: "new", step, parts: [] });
    else if (changed.has(step.id)) {
      changes.push({ kind: "changed", step, parts: changedParts(now.get(step.id)!, step) });
    }
  }
  return [...changes, ...added.map((step) => ({ kind: "removed" as const, step, parts: [] }))];
}
