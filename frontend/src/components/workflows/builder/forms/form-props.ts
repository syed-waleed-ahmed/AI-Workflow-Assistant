import type { StepOf, StepType } from "@/lib/api/types";

/** What the form of one kind of step gets. */
export interface FormProps<Type extends StepType> {
  step: StepOf<Type>;
  /**
   * Stores the settings. `field` names what is being typed in, so that a word is one change to
   * take back; without it the change stands on its own.
   */
  onChange: (config: StepOf<Type>["config"], field?: string) => void;
}
