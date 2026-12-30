import type { StepNeed, WorkflowStep } from "@/lib/api/types";

export const needsOf = (step: WorkflowStep): StepNeed[] => step.needs ?? [];

/** The ids of all steps that have to end before this one, near and far. */
export function ancestorsOf(steps: readonly WorkflowStep[], id: string): Set<string> {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const found = new Set<string>();
  const open = [id];
  for (let next = open.pop(); next !== undefined; next = open.pop()) {
    const step = byId.get(next);
    for (const need of step ? needsOf(step) : []) {
      if (found.has(need.step)) continue;
      found.add(need.step);
      open.push(need.step);
    }
  }
  return found;
}

/**
 * The steps in an order in which they can run. Where the connections leave it open, the order in
 * which they were added counts. Steps in a circle come last: the API names them as a problem.
 */
export function inOrder(steps: readonly WorkflowStep[]): WorkflowStep[] {
  const known = new Set(steps.map((step) => step.id));
  const done = new Set<string>();
  const ordered: WorkflowStep[] = [];
  let left = [...steps];
  while (left.length > 0) {
    const next = left.find((step) =>
      needsOf(step).every((need) => done.has(need.step) || !known.has(need.step)),
    );
    if (!next) return [...ordered, ...left];
    ordered.push(next);
    done.add(next.id);
    left = left.filter((step) => step !== next);
  }
  return ordered;
}

/** The steps that end before this one, in the order in which they run. */
export function stepsBefore(steps: readonly WorkflowStep[], id: string): WorkflowStep[] {
  const above = ancestorsOf(steps, id);
  return inOrder(steps).filter((step) => above.has(step.id) && step.id !== id);
}

/** Whether `id` can wait for `other` without a circle. */
export function canFollow(steps: readonly WorkflowStep[], id: string, other: string): boolean {
  return id !== other && !ancestorsOf(steps, other).has(id);
}

const sameNeed = (a: StepNeed, b: StepNeed) =>
  a.step === b.step && (a.branch ?? null) === (b.branch ?? null);

function withoutRepeats(needs: readonly StepNeed[]): StepNeed[] {
  return needs.filter((need, index) => needs.findIndex((other) => sameNeed(need, other)) === index);
}

function replaceStep(
  steps: readonly WorkflowStep[],
  id: string,
  change: (step: WorkflowStep) => WorkflowStep,
): WorkflowStep[] {
  return steps.map((step) => (step.id === id ? change(step) : step));
}

/** Lets `id` wait for `need.step`. Another branch of the same condition replaces the one before. */
export function connect(
  steps: readonly WorkflowStep[],
  id: string,
  need: StepNeed,
): WorkflowStep[] {
  return replaceStep(steps, id, (step) => {
    const present = needsOf(step).some((other) => other.step === need.step);
    const needs = present
      ? needsOf(step).map((other) => (other.step === need.step ? need : other))
      : [...needsOf(step), need];
    return { ...step, needs: withoutRepeats(needs) };
  });
}

export function disconnect(
  steps: readonly WorkflowStep[],
  id: string,
  other: string,
): WorkflowStep[] {
  return replaceStep(steps, id, (step) => ({
    ...step,
    needs: needsOf(step).filter((need) => need.step !== other),
  }));
}

/** The step without the settings that point at `gone`, so that its form asks for them again. */
function withoutSource(step: WorkflowStep, gone: string): WorkflowStep {
  if (step.type === "transform" || step.type === "compute" || step.type === "analyse") {
    if (step.config.input !== gone) return step;
    return { ...step, config: { ...step.config, input: null } } as WorkflowStep;
  }
  if (step.type === "condition" && step.config.check === "figures_checked") {
    if (step.config.step === gone) return { ...step, config: { ...step.config, step: null } };
  }
  return step;
}

/** Removes a step. Those that waited for it now wait for what it waited for, so the chain holds. */
export function removeStep(steps: readonly WorkflowStep[], id: string): WorkflowStep[] {
  const removed = steps.find((step) => step.id === id);
  if (!removed) return [...steps];
  return steps
    .filter((step) => step !== removed)
    .map((step) => {
      const rest = withoutSource(step, id);
      if (!needsOf(step).some((need) => need.step === id)) return rest;
      const needs = needsOf(step).flatMap((need) => (need.step === id ? needsOf(removed) : [need]));
      return { ...rest, needs: withoutRepeats(needs) };
    });
}

/**
 * Adds a step after another one. In a plain chain the next step then waits for the new one, so
 * the new step lands between the two instead of beside the next one.
 */
export function insertAfter(
  steps: readonly WorkflowStep[],
  step: WorkflowStep,
  after: WorkflowStep | undefined,
): WorkflowStep[] {
  if (!after) return [...steps, step];
  const need = needsOf(step).find((item) => item.step === after.id);
  const followers = steps.filter((other) =>
    needsOf(other).some((item) => need !== undefined && sameNeed(item, need)),
  );
  const between = followers.length === 1 && step.type !== "condition" ? followers[0] : undefined;
  const moved = between
    ? replaceStep(steps, between.id, (other) => ({
        ...other,
        needs: needsOf(other).map((item) =>
          need && sameNeed(item, need) ? { step: step.id, branch: null } : item,
        ),
      }))
    : [...steps];
  const place = moved.findIndex((other) => other.id === after.id);
  return [...moved.slice(0, place + 1), step, ...moved.slice(place + 1)];
}

/** "Sales" or "Enough rows? (yes)": what a step waits for, in words. */
export function needLabel(steps: readonly WorkflowStep[], need: StepNeed): string {
  const name = steps.find((step) => step.id === need.step)?.name ?? need.step;
  return need.branch ? `${name} (${need.branch})` : name;
}

/**
 * Where a step stands when it does not simply follow the one above it in the list: "After Enough
 * rows? (yes)", or that it waits for nothing. Null for a step that follows the one above.
 */
export function placeLabel(
  steps: readonly WorkflowStep[],
  ordered: readonly WorkflowStep[],
  index: number,
): string | null {
  const step = ordered[index];
  if (!step) return null;
  const needs = needsOf(step);
  if (needs.length === 0) return index === 0 ? null : "Starts with the run";
  const [only] = needs;
  if (needs.length === 1 && only && !only.branch && only.step === ordered[index - 1]?.id) {
    return null;
  }
  return `After ${needs.map((need) => needLabel(steps, need)).join(" and ")}`;
}
