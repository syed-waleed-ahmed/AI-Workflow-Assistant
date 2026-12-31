"use client";

import dynamic from "next/dynamic";
import { useCallback, useMemo } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import type { Run, WorkflowStep } from "@/lib/api/types";
import { edgeId } from "@/lib/workflows/canvas";
import { needsOf } from "@/lib/workflows/graph";
import { StepBadge } from "./step-badge";

/** Drawn in the browser only, and loaded when someone asks for it: most visits never do. */
const WorkflowCanvas = dynamic(
  () =>
    import("@/components/workflows/canvas/workflow-canvas").then((module) => module.WorkflowCanvas),
  { ssr: false, loading: () => <Skeleton className="h-full w-full" /> },
);

interface RunDiagramProps {
  run: Run;
  /** The step that is marked, by the id it has in the workflow. */
  chosen: string | null;
  onChoose: (stepId: string) => void;
}

/**
 * The steps of a run as boxes with lines between them: which step ran after which, how each of them
 * went, and which were left out. It shows the workflow as it was when the run started. The list
 * beside it has the results.
 */
export function RunDiagram({ run, chosen, onChoose }: RunDiagramProps) {
  const { definition, steps: runs } = run;
  // In the order and with the numbers of the list, which is how the API listed them for this run.
  const steps = useMemo(() => {
    const defined = new Map((definition.steps ?? []).map((step) => [step.id, step]));
    return runs.flatMap((step) => defined.get(step.step_id) ?? []);
  }, [definition, runs]);
  const numbers = useMemo(
    () => new Map(runs.map((step, index) => [step.step_id, index + 1])),
    [runs],
  );
  const leftOut = useMemo(
    () => new Set(runs.filter((step) => step.status === "skipped").map((step) => step.step_id)),
    [runs],
  );
  // The way of the answer that a condition did not give, and every way out of a step that never
  // ran. A step can still run after such a way when another one leads to it.
  const notTaken = useMemo(() => {
    const state = new Map(runs.map((step) => [step.step_id, step]));
    return new Set(
      steps.flatMap((step) =>
        needsOf(step)
          .filter((need) => {
            const before = state.get(need.step);
            if (!before) return false;
            if (before.status === "skipped") return true;
            const answer = before.output?.branch;
            return Boolean(need.branch && answer) && need.branch !== answer;
          })
          .map((need) => edgeId(need.step, step.id)),
      ),
    );
  }, [steps, runs]);
  const badge = useCallback(
    (step: WorkflowStep) => {
      const state = runs.find((item) => item.step_id === step.id);
      return state ? <StepBadge step={state} short /> : null;
    },
    [runs],
  );
  return (
    <WorkflowCanvas
      label="Diagram of the steps"
      steps={steps}
      selected={chosen}
      onSelect={onChoose}
      badge={badge}
      numbers={numbers}
      faded={leftOut}
      fadedLines={notTaken}
      stepHint="Press Enter or Space to go to this step in the list of steps."
    />
  );
}
