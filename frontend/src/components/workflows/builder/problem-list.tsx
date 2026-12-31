"use client";

import { ChevronRight, CircleAlert, TriangleAlert } from "lucide-react";
import { useId } from "react";
import type { WorkflowStep } from "@/lib/api/types";
import { pluralize } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { Listed } from "@/lib/workflows/problems";

interface ProblemListProps {
  problems: readonly Listed[];
  /** The steps in the order in which the list names them. */
  steps: readonly WorkflowStep[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Shows the step in which a problem is. */
  onShow: (step: string) => void;
}

/** What the list is about, in one sentence. */
function summary(problems: readonly Listed[]): string {
  const errors = problems.filter((item) => item.level === "error").length;
  const warnings = problems.length - errors;
  if (errors === 0) {
    return `${pluralize(warnings, "warning")}. The workflow can be published with ${warnings === 1 ? "it" : "them"}.`;
  }
  const rest = warnings > 0 ? `, and ${pluralize(warnings, "warning")}` : "";
  return `${pluralize(errors, "problem")} to solve before the workflow can be published${rest}.`;
}

interface Group {
  /** Null: problems of the workflow as a whole, or of a step that this page no longer has. */
  step: WorkflowStep | null;
  problems: Listed[];
}

/** The problems step by step, those of no step first. */
function byStep(problems: readonly Listed[], steps: readonly WorkflowStep[]): Group[] {
  const known = new Set(steps.map((step) => step.id));
  const groups: Group[] = [
    { step: null, problems: problems.filter((item) => !known.has(item.problem.step ?? "")) },
    ...steps.map((step) => ({
      step,
      problems: problems.filter((item) => item.problem.step === step.id),
    })),
  ];
  return groups.filter((group) => group.problems.length > 0);
}

/**
 * Every problem of the saved draft, in the words of the API, under the step it is in. Each is
 * also shown at its step and at its field. This list is where Publish and Test send a person
 * when something is in the way.
 */
export function ProblemList({ problems, steps, open, onOpenChange, onShow }: ProblemListProps) {
  const id = useId();
  if (problems.length === 0) return null;
  return (
    <section
      tabIndex={-1}
      data-problems
      aria-labelledby={`${id}-title`}
      className="scroll-mt-20 rounded-lg border border-border bg-surface"
    >
      <h2 id={`${id}-title`} className="text-sm leading-6">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          onClick={() => onOpenChange(!open)}
          className="flex w-full items-start gap-2 rounded-lg px-4 py-3 text-left"
        >
          <ChevronRight
            className={cn(
              "mt-1 size-4 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-90",
            )}
            aria-hidden="true"
          />
          <span className="min-w-0 wrap-break-word">
            <span className="font-semibold">Problems.</span>{" "}
            <span className="text-muted-foreground">{summary(problems)}</span>
          </span>
        </button>
      </h2>
      <div id={`${id}-list`} hidden={!open} className="space-y-3 border-t border-border px-4 py-3">
        {byStep(problems, steps).map(({ step, problems: listed }) => (
          <div key={step?.id ?? ""} className="space-y-1">
            {step ? (
              <h3 className="text-sm leading-6">
                <button
                  type="button"
                  onClick={() => onShow(step.id)}
                  className="rounded-sm text-left font-medium wrap-break-word text-accent-text underline-offset-4 hover:underline"
                >
                  {step.name}
                </button>
              </h3>
            ) : null}
            <ul className="space-y-1">
              {listed.map(({ problem, level }, index) => {
                const Icon = level === "error" ? CircleAlert : TriangleAlert;
                return (
                  <li key={index} className="flex items-start gap-2 text-sm leading-6">
                    <Icon
                      className={cn(
                        "mt-1 size-4 shrink-0",
                        level === "error" ? "text-destructive-text" : "text-warning-text",
                      )}
                      aria-hidden="true"
                    />
                    <p className="min-w-0 wrap-break-word">
                      <span className="sr-only">{level === "error" ? "Problem:" : "Warning:"}</span>{" "}
                      {problem.message}
                    </p>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
