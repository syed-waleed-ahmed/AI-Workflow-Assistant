"use client";

import { createContext, useContext } from "react";
import type { StepOutput, WorkflowStep } from "@/lib/api/types";
import type { SourceColumns } from "@/lib/workflows/columns";
import type { Listed } from "@/lib/workflows/problems";

/** What the settings of one step work with. */
export interface StepScope {
  /** All steps of the draft. */
  steps: readonly WorkflowStep[];
  step: WorkflowStep;
  /**
   * Changes the step. `field` names what is being typed in, so that a word is one change to take
   * back; without it the change stands on its own.
   */
  change: (update: (step: WorkflowStep) => WorkflowStep, field?: string) => void;
  /** The problems of the step, by the place of its form at which they are shown. */
  problems: ReadonlyMap<string, readonly Listed[]>;
  /** The results of the newest run that still fit the steps as they are now. */
  outputs: ReadonlyMap<string, StepOutput>;
  /** The columns of the data steps, where they are known. */
  sources: SourceColumns;
  /** The heading of a part of the form: one level below the heading of the settings. */
  heading: "h3" | "h4";
}

const Scope = createContext<StepScope | null>(null);

export const StepScopeProvider = Scope.Provider;

export function useStepScope(): StepScope {
  const scope = useContext(Scope);
  if (!scope) throw new Error("The settings of a step are used outside of a step.");
  return scope;
}

const NONE: readonly Listed[] = [];

/** The problems that stand at one place of the form. */
export function useProblemsAt(place: string | undefined): readonly Listed[] {
  const { problems } = useStepScope();
  return (place === undefined ? undefined : problems.get(place)) ?? NONE;
}
