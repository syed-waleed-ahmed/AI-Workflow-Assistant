"use client";

import { NativeSelect } from "@/components/ui/input";
import { stepsBefore } from "@/lib/workflows/graph";
import { hasData } from "@/lib/workflows/steps";
import { SettingField } from "./field";
import { useStepScope } from "./scope";

interface TableSelectProps {
  value: string | null | undefined;
  onChange: (step: string | null) => void;
}

/** The step whose table this step works on: one of the steps with data that run before it. */
export function TableSelect({ value, onChange }: TableSelectProps) {
  const { steps, step } = useStepScope();
  const options = stepsBefore(steps, step.id).filter(hasData);
  const current = value ?? "";
  const other = options.some((option) => option.id === current)
    ? undefined
    : steps.find((item) => item.id === current);
  return (
    <SettingField
      label="Data from"
      place="config.input"
      hint="The step whose table this step works on. It has to run before this one."
    >
      {(control) => (
        <NativeSelect
          {...control}
          value={current}
          onChange={(event) => onChange(event.target.value || null)}
        >
          <option value="">
            {options.length > 0 ? "Choose a step" : "No step before this one has a table"}
          </option>
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
          {current && !options.some((option) => option.id === current) ? (
            <option value={current}>
              {other ? other.name : `A step that is gone (${current})`}
            </option>
          ) : null}
        </NativeSelect>
      )}
    </SettingField>
  );
}
