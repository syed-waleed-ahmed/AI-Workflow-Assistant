"use client";

import { Braces } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect } from "@/components/ui/input";
import type { StepOf } from "@/lib/api/types";
import { CONDITION_OPERATORS, constantFor, constantText } from "@/lib/workflows/form-values";
import { stepsBefore } from "@/lib/workflows/graph";
import { MAX_LENGTH } from "@/lib/workflows/limits";
import { optionAt } from "@/lib/workflows/values";
import { SettingField } from "../field";
import { useStepScope } from "../scope";
import { PathInWords, useValueGroups } from "../text-with-values";
import { ValuePicker } from "../value-picker";
import type { FormProps } from "./form-props";

type Config = StepOf<"condition">["config"];
type Compare = Extract<Config, { check: "value" }>;
type Figures = Extract<Config, { check: "figures_checked" }>;

const CHECKS: readonly (readonly [Config["check"], string])[] = [
  ["value", "A value of an earlier step"],
  ["figures_checked", "Every figure of an analysis is checked"],
];

function emptyConfig(check: Config["check"]): Config {
  return check === "value"
    ? { check, path: "", operator: "gt", value: null }
    : { check, step: null };
}

interface PartProps<Part extends Config> {
  config: Part;
  onChange: (config: Config, field?: string) => void;
}

function CompareFields({ config, onChange }: PartProps<Compare>) {
  const groups = useValueGroups();
  const [picking, setPicking] = useState(false);
  // What is typed to compare with. "2." is stored as the number 2, and has to stay "2." in the
  // field for the person to go on to "2.5". It counts for as long as it still means what is stored.
  const [typed, setTyped] = useState<string | null>(null);
  const constant =
    typed !== null && constantFor(config.operator, typed) === config.value
      ? typed
      : constantText(config.value);
  const known = optionAt(config.path, groups);
  return (
    <>
      <SettingField
        label="Value"
        place="config.path"
        hint={
          known ? (
            <PathInWords path={config.path} groups={groups} />
          ) : (
            "Choose a value of a step that runs before this one, or write its path, such as sales.table[last].revenue."
          )
        }
      >
        {(control) => (
          <div className="flex min-w-0 flex-wrap gap-2">
            <Input
              {...control}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={MAX_LENGTH.path}
              className="min-w-40 flex-1 font-mono text-[13px]"
              value={config.path}
              onChange={(event) => onChange({ ...config, path: event.target.value }, "config.path")}
            />
            {groups.length > 0 ? (
              <Button variant="outline" onClick={() => setPicking(true)}>
                <Braces aria-hidden="true" />
                Choose a value
              </Button>
            ) : null}
            <ValuePicker
              open={picking}
              onOpenChange={setPicking}
              groups={groups}
              onChoose={(option) => onChange({ ...config, path: option.path })}
            />
          </div>
        )}
      </SettingField>
      <SettingField label="The answer is yes when it">
        {(control) => (
          <NativeSelect
            {...control}
            value={config.operator}
            onChange={(event) => {
              const operator = event.target.value as Compare["operator"];
              // The same text, read again: "greater" and "less" need it as a number.
              const value = constantFor(operator, constant);
              onChange({ ...config, operator, value });
            }}
          >
            {CONDITION_OPERATORS.map(({ operator, label }) => (
              <option key={operator} value={operator}>
                {label}
              </option>
            ))}
          </NativeSelect>
        )}
      </SettingField>
      {config.operator === "is_empty" ? null : (
        <SettingField label="Compare with" place="config.value">
          {(control) => (
            <Input
              {...control}
              autoComplete="off"
              value={constant}
              onChange={(event) => {
                setTyped(event.target.value);
                onChange(
                  { ...config, value: constantFor(config.operator, event.target.value) },
                  "config.value",
                );
              }}
            />
          )}
        </SettingField>
      )}
    </>
  );
}

function FiguresFields({ config, onChange }: PartProps<Figures>) {
  const { steps, step } = useStepScope();
  const analyses = stepsBefore(steps, step.id).filter((item) => item.type === "analyse");
  const current = config.step ?? "";
  const listed = analyses.some((item) => item.id === current);
  const other = steps.find((item) => item.id === current);
  return (
    <SettingField
      label="Analysis"
      place="config.step"
      hint="The answer is yes when every figure in the report of this analysis agrees with the computed results."
    >
      {(control) => (
        <NativeSelect
          {...control}
          value={current}
          onChange={(event) => onChange({ ...config, step: event.target.value || null })}
        >
          <option value="">
            {analyses.length > 0 ? "Choose an analysis" : "No analysis runs before this step"}
          </option>
          {analyses.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
          {current && !listed ? (
            <option value={current}>
              {other ? other.name : `A step that is gone (${current})`}
            </option>
          ) : null}
        </NativeSelect>
      )}
    </SettingField>
  );
}

/** A step that goes on one way or the other: the steps after it follow its yes or its no. */
export function ConditionForm({ step, onChange }: FormProps<"condition">) {
  const { config } = step;
  return (
    <>
      <SettingField
        label="What decides"
        hint="The steps after this one follow either its yes or its no. Which one, each of them says under “Runs after”."
      >
        {(control) => (
          <NativeSelect
            {...control}
            value={config.check}
            onChange={(event) => onChange(emptyConfig(event.target.value as Config["check"]))}
          >
            {CHECKS.map(([check, label]) => (
              <option key={check} value={check}>
                {label}
              </option>
            ))}
          </NativeSelect>
        )}
      </SettingField>
      {config.check === "value" ? (
        <CompareFields config={config} onChange={onChange} />
      ) : (
        <FiguresFields config={config} onChange={onChange} />
      )}
    </>
  );
}
