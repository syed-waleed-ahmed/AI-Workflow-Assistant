"use client";

import { X } from "lucide-react";
import { useId } from "react";
import { NativeSelect } from "@/components/ui/input";
import type { StepNeed, WorkflowStep } from "@/lib/api/types";
import { canFollow, connect, disconnect, inOrder, needsOf } from "@/lib/workflows/graph";
import { STEP_INFO } from "@/lib/workflows/steps";
import { ProblemLines, SettingGroup } from "./field";
import { IconButton } from "./inputs";
import { useProblemsAt, useStepScope } from "./scope";
import { useListFocus } from "./use-list-focus";

/** The step with a change that the graph functions make to it. */
function alone(
  step: WorkflowStep,
  change: (steps: readonly WorkflowStep[]) => WorkflowStep[],
): WorkflowStep {
  return change([step])[0] ?? step;
}

interface NeedRowProps {
  need: StepNeed;
  index: number;
  /** Told before the row goes, so that the focus finds a new place. */
  onRemoved: () => void;
}

function NeedRow({ need, index, onRemoved }: NeedRowProps) {
  const id = useId();
  const { steps, change } = useStepScope();
  const problems = useProblemsAt(`needs[${index}]`);
  const before = steps.find((step) => step.id === need.step);
  const name = before ? before.name : `A step that is gone (${need.step})`;
  const condition = before?.type === "condition";
  const set = (branch: StepNeed["branch"]) =>
    change((step) => alone(step, (list) => connect(list, step.id, { step: need.step, branch })));
  return (
    <li data-row="need" className="space-y-1.5 py-2 pr-1 pl-3">
      <div
        role="group"
        aria-label={name}
        aria-describedby={problems.length > 0 ? `${id}-problems` : undefined}
        className="flex flex-wrap items-center gap-x-2 gap-y-1.5"
      >
        <p className="min-w-0 flex-1 basis-32 text-sm leading-6 wrap-break-word">
          {name}
          {before ? (
            <span className="text-xs text-muted-foreground"> · {STEP_INFO[before.type].label}</span>
          ) : null}
        </p>
        {condition || need.branch ? (
          <NativeSelect
            aria-label={`When to follow ${name}`}
            aria-invalid={problems.some((item) => item.level === "error") || undefined}
            className="w-auto max-w-full"
            value={need.branch ?? ""}
            onChange={(event) => set((event.target.value || null) as StepNeed["branch"])}
          >
            {condition ? (
              <>
                {need.branch ? null : <option value="">Choose yes or no</option>}
                <option value="yes">When its answer is yes</option>
                <option value="no">When its answer is no</option>
              </>
            ) : (
              <>
                {/* Only a condition has answers. This takes a left-over one away. */}
                <option value="">Whatever happens</option>
                <option value={need.branch ?? ""}>When its answer is {need.branch}</option>
              </>
            )}
          </NativeSelect>
        ) : null}
        <IconButton
          label={`Do not wait for ${name}`}
          data-act="need-remove"
          onClick={() => {
            onRemoved();
            change((step) => alone(step, (list) => disconnect(list, step.id, need.step)));
          }}
        >
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <ProblemLines id={`${id}-problems`} problems={problems} />
    </li>
  );
}

/** The steps that this one waits for, and after a condition, on which answer it follows. */
export function RunsAfter() {
  const { steps, step, change } = useStepScope();
  const [box, focus] = useListFocus("need");
  const needs = needsOf(step);
  const others = inOrder(steps).filter(
    (other) => !needs.some((need) => need.step === other.id) && canFollow(steps, step.id, other.id),
  );
  const add = (other: WorkflowStep | undefined) => {
    if (!other) return;
    const branch = other.type === "condition" ? ("yes" as const) : null;
    change((current) =>
      alone(current, (list) => connect(list, current.id, { step: other.id, branch })),
    );
  };
  return (
    <SettingGroup
      label="Runs after"
      place="needs"
      hint={
        needs.length === 0
          ? "Nothing yet, so it starts when the run starts."
          : "It starts when all of these have ended."
      }
    >
      <div ref={box} className="flex min-w-0 flex-col gap-2">
        {needs.length > 0 ? (
          <ul className="divide-y divide-border rounded-md border border-border">
            {needs.map((need, index) => (
              <NeedRow key={index} need={need} index={index} onRemoved={focus.removed} />
            ))}
          </ul>
        ) : null}
        {others.length > 0 ? (
          <NativeSelect
            aria-label="Wait for another step"
            data-act="need-add"
            value=""
            onChange={(event) => add(others.find((other) => other.id === event.target.value))}
          >
            <option value="">Wait for another step…</option>
            {others.map((other) => (
              <option key={other.id} value={other.id}>
                {other.name}
              </option>
            ))}
          </NativeSelect>
        ) : null}
      </div>
    </SettingGroup>
  );
}
