"use client";

import { ChevronRight, Plus } from "lucide-react";
import { useId, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { StepType, WorkflowStep } from "@/lib/api/types";
import { pluralize } from "@/lib/format";
import { cn } from "@/lib/utils";
import { placeLabel } from "@/lib/workflows/graph";
import type { ProblemCount } from "@/lib/workflows/problems";
import { STEP_INFO, STEP_TYPES } from "@/lib/workflows/steps";
import { AddStepMenu } from "./add-step-menu";

/** Adds a step of a kind after `after`: on a branch when `after` is a condition. */
export type AddStep = (
  type: StepType,
  after: WorkflowStep | undefined,
  branch?: "yes" | "no",
) => void;

interface AddButtonsProps {
  step: WorkflowStep;
  onAdd: AddStep;
  onAdded: () => void;
}

/** "Add a step after this one". A condition has two ways on, so it has a button for each. */
export function AddButtons({ step, onAdd, onAdded }: AddButtonsProps) {
  if (step.type !== "condition") {
    return (
      <AddStepMenu
        heading={`After “${step.name}”`}
        onAdd={(type) => onAdd(type, step)}
        onAdded={onAdded}
      >
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Add a step after “${step.name}”`}
          title="Add a step after this one"
          className="text-muted-foreground hover:text-foreground"
        >
          <Plus aria-hidden="true" />
        </Button>
      </AddStepMenu>
    );
  }
  return (
    <div className="-ml-2 flex flex-wrap gap-x-1">
      {(["yes", "no"] as const).map((branch) => (
        <AddStepMenu
          key={branch}
          heading={`After “${step.name}”, when its answer is ${branch}`}
          onAdd={(type) => onAdd(type, step, branch)}
          onAdded={onAdded}
        >
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Add a step after “${step.name}” when its answer is ${branch}`}
            title={`Add a step for the answer ${branch}`}
            className="gap-1 px-2 text-muted-foreground hover:text-foreground"
          >
            <Plus aria-hidden="true" />
            When {branch}
          </Button>
        </AddStepMenu>
      ))}
    </div>
  );
}

interface RowProps extends AddButtonsProps {
  number: number;
  /** Where the step stands, when it does not simply follow the row above. */
  place: string | null;
  count: ProblemCount | undefined;
  selected: boolean;
  /** Whether the settings stand beside the list. Otherwise they open inside the row. */
  beside: boolean;
  onSelect: () => void;
  /** The settings of the step, shown inside the row when they are not beside the list. */
  children: ReactNode;
}

function StepRow({
  step,
  number,
  place,
  count,
  selected,
  beside,
  onSelect,
  onAdd,
  onAdded,
  children,
}: RowProps) {
  const id = useId();
  const open = selected && !beside;
  // A condition has two buttons with words. They stand under its name, which keeps its width.
  const branches = step.type === "condition";
  const adding = <AddButtons step={step} onAdd={onAdd} onAdded={onAdded} />;
  return (
    <li>
      <div
        className={cn("flex items-start gap-2 px-3 py-2.5 sm:px-4", selected && "bg-accent-soft")}
      >
        <span
          aria-hidden="true"
          className="tabular w-5 shrink-0 text-sm leading-6 text-muted-foreground"
        >
          {number}
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <button
            type="button"
            data-step={step.id}
            aria-current={beside && selected ? "true" : undefined}
            aria-expanded={beside ? undefined : selected}
            aria-controls={open ? `${id}-settings` : undefined}
            onClick={onSelect}
            className="flex w-full min-w-0 items-start gap-1 rounded-sm text-left"
          >
            <span className="min-w-0 flex-1 space-y-0.5">
              <span
                className={cn(
                  "block text-sm leading-6 font-medium wrap-break-word",
                  selected && "text-accent-text",
                )}
              >
                {step.name}
              </span>
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 text-muted-foreground">
                <span>{STEP_INFO[step.type].label}</span>
                {place ? <span className="wrap-break-word">{place}</span> : null}
                {count?.errors ? (
                  <Badge tone="danger">{pluralize(count.errors, "problem")}</Badge>
                ) : null}
                {count?.warnings ? (
                  <Badge tone="warning">{pluralize(count.warnings, "warning")}</Badge>
                ) : null}
              </span>
            </span>
            {beside ? null : (
              <ChevronRight
                className={cn(
                  "mt-1 size-4 shrink-0 text-muted-foreground transition-transform",
                  selected && "rotate-90",
                )}
                aria-hidden="true"
              />
            )}
          </button>
          {branches ? adding : null}
        </div>
        {branches ? null : adding}
      </div>
      {open ? (
        <div id={`${id}-settings`} className="border-t border-border px-3 py-4 sm:px-4">
          {children}
        </div>
      ) : null}
    </li>
  );
}

interface OutlineProps {
  /** All steps, as the draft holds them. */
  steps: readonly WorkflowStep[];
  /** The same steps in the order in which they run. */
  ordered: readonly WorkflowStep[];
  selected: string | null;
  beside: boolean;
  counts: ReadonlyMap<string, ProblemCount>;
  onSelect: (id: string) => void;
  onAdd: AddStep;
  onAdded: () => void;
  /** The settings of a step, for the row that is open. */
  settings: (step: WorkflowStep) => ReactNode;
}

/** The steps in the order in which they run. A step is added after any of them. */
export function Outline({
  steps,
  ordered,
  selected,
  beside,
  counts,
  onSelect,
  onAdd,
  onAdded,
  settings,
}: OutlineProps) {
  const id = useId();
  const last = ordered.at(-1);
  return (
    <section aria-labelledby={id} className="min-w-0 space-y-3">
      <h2 id={id} className="text-sm font-semibold">
        Steps
      </h2>
      <ol className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
        {ordered.map((step, index) => (
          <StepRow
            key={step.id}
            step={step}
            number={index + 1}
            place={placeLabel(steps, ordered, index)}
            count={counts.get(step.id)}
            selected={step.id === selected}
            beside={beside}
            onSelect={() => onSelect(step.id)}
            onAdd={onAdd}
            onAdded={onAdded}
          >
            {step.id === selected && !beside ? settings(step) : null}
          </StepRow>
        ))}
      </ol>
      {last && last.type !== "condition" ? (
        <AddStepMenu
          heading={`After “${last.name}”`}
          onAdd={(type) => onAdd(type, last)}
          onAdded={onAdded}
        >
          <Button
            variant="outline"
            size="sm"
            aria-label="Add a step at the end"
            className="w-full border-dashed text-muted-foreground hover:text-foreground"
          >
            <Plus aria-hidden="true" />
            Add a step
          </Button>
        </AddStepMenu>
      ) : null}
    </section>
  );
}

/** How to begin an empty workflow: the kinds of step, each with what it does. */
export function FirstStep({ onAdd }: { onAdd: (type: StepType) => void }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-4">
      <div className="space-y-1">
        <h2 id={id} tabIndex={-1} data-begin className="w-fit rounded-sm text-sm font-semibold">
          Choose the first step
        </h2>
        <p className="max-w-2xl text-sm leading-6 text-muted-foreground">
          A workflow is a list of steps that run one after another. Most begin by getting data.
          Nothing runs until you test or publish it.
        </p>
      </div>
      <ul className="grid gap-2 sm:grid-cols-2">
        {STEP_TYPES.map((type) => (
          <li key={type}>
            <button
              type="button"
              onClick={() => onAdd(type)}
              className="flex h-full w-full flex-col gap-0.5 rounded-lg border border-border bg-card px-4 py-3 text-left transition-colors hover:border-input hover:bg-surface"
            >
              <span className="text-sm leading-6 font-medium">{STEP_INFO[type].label}</span>
              <span className="text-sm leading-6 text-muted-foreground">
                {STEP_INFO[type].description}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
