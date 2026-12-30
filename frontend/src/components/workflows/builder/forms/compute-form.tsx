"use client";

import { useId, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ToolField, ToolForm } from "@/lib/api/types";
import { useWorkflowTools } from "@/lib/query/workflow-hooks";
import { columnsFrom } from "@/lib/workflows/columns";
import {
  calculationsOf,
  choiceLabel,
  filtersOf,
  metricsOf,
  namesOf,
} from "@/lib/workflows/form-values";
import { MAX_LENGTH } from "@/lib/workflows/limits";
import { ProblemLines, SettingField, SettingGroup } from "../field";
import { FiltersField } from "../filters-field";
import { ColumnInput, ListEditor } from "../inputs";
import { CalculationsField, MetricsField } from "../metrics-field";
import { useProblemsAt, useStepScope } from "../scope";
import { TableSelect } from "../table-select";
import type { FormProps } from "./form-props";

type Args = Record<string, unknown>;

/** The settings that a calculation keeps when another one is chosen: those that both have. */
function keptArgs(args: Args, from: ToolForm | undefined, to: ToolForm | undefined): Args {
  const kept: Args = {};
  for (const field of to?.fields ?? []) {
    const before = from?.fields.find((item) => item.name === field.name);
    if (before?.kind === field.kind && field.name in args) kept[field.name] = args[field.name];
  }
  return kept;
}

interface FieldProps {
  field: ToolField;
  value: unknown;
  /** The columns of the table, with those that are calculated first. Undefined: not known. */
  columns: readonly string[] | undefined;
  /** Stores the setting. Undefined takes it out, so that the calculation uses its own default. */
  onChange: (value: unknown, typed?: string) => void;
}

const text = (value: unknown) =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";

/** A yes or no, as a box to tick. */
function SwitchField({ field, value, onChange }: FieldProps) {
  const id = useId();
  const problems = useProblemsAt(`config.args.${field.name}`);
  const described = [field.help ? `${id}-hint` : null, problems.length ? `${id}-problems` : null];
  const on = typeof value === "boolean" ? value : field.default === true;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="checkbox"
          className="size-4 shrink-0 accent-primary"
          checked={on}
          aria-describedby={described.filter(Boolean).join(" ") || undefined}
          onChange={(event) => onChange(event.target.checked)}
        />
        <Label htmlFor={id}>{field.label}</Label>
      </div>
      {field.help ? (
        <p id={`${id}-hint`} className="text-xs leading-5 text-muted-foreground">
          {field.help}
        </p>
      ) : null}
      <ProblemLines id={`${id}-problems`} problems={problems} />
    </div>
  );
}

/** One setting of a calculation, shown as the API describes it. */
function ArgumentField(props: FieldProps) {
  const { field, value, columns, onChange } = props;
  const place = `config.args.${field.name}`;
  const hint = field.help || undefined;
  const { label, required } = field;
  const fallback = text(field.default);
  switch (field.kind) {
    case "switch":
      return <SwitchField {...props} />;
    case "column":
      return (
        <SettingField label={label} place={place} hint={hint} required={required}>
          {(control) => (
            <ColumnInput
              {...control}
              value={text(value)}
              columns={columns}
              onChange={(column) => onChange(column || undefined, place)}
            />
          )}
        </SettingField>
      );
    case "columns":
      return (
        <SettingGroup label={label} place={place} hint={hint} required={required}>
          <ListEditor
            noun="column"
            movable
            maxLength={MAX_LENGTH.column}
            items={namesOf(value)}
            options={columns}
            onChange={(items) => onChange(items.length > 0 ? items : undefined)}
          />
        </SettingGroup>
      );
    case "metrics":
      return (
        <MetricsField
          label={label}
          place={place}
          hint={hint}
          required={required}
          value={metricsOf(value)}
          columns={columns}
          onChange={(rows, typed) => onChange(rows.length > 0 ? rows : undefined, typed)}
        />
      );
    case "filters":
      return (
        <FiltersField
          label={label}
          place={place}
          hint={hint}
          required={required}
          value={filtersOf(value)}
          columns={columns}
          onChange={(rows, typed) => onChange(rows.length > 0 ? rows : undefined, typed)}
        />
      );
    case "calculations":
      return (
        <CalculationsField
          label={label}
          place={place}
          hint={hint}
          required={required}
          value={calculationsOf(value)}
          onChange={(rows, typed) => onChange(rows.length > 0 ? rows : undefined, typed)}
        />
      );
    case "choice": {
      const chosen = text(value) || fallback;
      return (
        <SettingField label={label} place={place} hint={hint} required={required}>
          {(control) => (
            <NativeSelect
              {...control}
              value={chosen}
              onChange={(event) => onChange(event.target.value || undefined)}
            >
              {fallback ? null : <option value="">Choose</option>}
              {field.options.map((option) => (
                <option key={option} value={option}>
                  {choiceLabel(option)}
                </option>
              ))}
              {chosen && !field.options.includes(chosen) ? (
                <option value={chosen}>{chosen}</option>
              ) : null}
            </NativeSelect>
          )}
        </SettingField>
      );
    }
    case "number":
      return (
        <SettingField label={label} place={place} hint={hint} required={required}>
          {(control) => (
            <Input
              {...control}
              type="number"
              inputMode="decimal"
              step="any"
              className="max-w-40"
              placeholder={fallback}
              value={typeof value === "number" ? value : ""}
              onChange={(event) => {
                const number = event.target.valueAsNumber;
                onChange(Number.isFinite(number) ? number : undefined, place);
              }}
            />
          )}
        </SettingField>
      );
    case "date":
      return (
        <SettingField label={label} place={place} hint={hint} required={required}>
          {(control) => (
            <Input
              {...control}
              type="date"
              className="max-w-48"
              value={text(value)}
              onChange={(event) => onChange(event.target.value || undefined, place)}
            />
          )}
        </SettingField>
      );
    case "text":
      return (
        <SettingField label={label} place={place} hint={hint} required={required}>
          {(control) => (
            <Input
              {...control}
              autoComplete="off"
              placeholder={fallback}
              value={text(value)}
              onChange={(event) => onChange(event.target.value || undefined, place)}
            />
          )}
        </SettingField>
      );
  }
}

/** A step that runs one calculation with exact results. Its form comes from the API. */
export function ComputeForm({ step, onChange }: FormProps<"compute">) {
  const { steps, sources } = useStepScope();
  const tools = useWorkflowTools();
  const { config } = step;
  const args: Args = config.args ?? {};
  const forms = tools.data?.items ?? [];
  const tool = forms.find((item) => item.name === config.tool);

  const table = columnsFrom(steps, config.input, sources);
  const calculated = calculationsOf(args.derived).flatMap((item) => item.name.trim() || []);
  const columns = table ? [...table, ...calculated.filter((name) => !table.includes(name))] : table;

  const setArg = (name: string, value: unknown, typed?: string) => {
    const next = { ...args };
    if (value === undefined) delete next[name];
    else next[name] = value;
    onChange({ ...config, args: next }, typed);
  };

  let hint: ReactNode = tool?.description;
  if (tools.isError) {
    hint = (
      <>
        The calculations could not be loaded.{" "}
        <Button variant="link" className="text-xs" onClick={() => void tools.refetch()}>
          Try again
        </Button>
      </>
    );
  }
  return (
    <>
      <TableSelect value={config.input} onChange={(input) => onChange({ ...config, input })} />
      {/* Several calculations have a setting that the API calls "Calculation": sum, average… */}
      <SettingField label="Kind of calculation" place="config.tool" hint={hint}>
        {(control) => (
          <NativeSelect
            {...control}
            value={config.tool}
            onChange={(event) => {
              const next = forms.find((item) => item.name === event.target.value);
              onChange({ ...config, tool: event.target.value, args: keptArgs(args, tool, next) });
            }}
          >
            <option value="">
              {tools.isPending ? "Loading the calculations…" : "Choose a calculation"}
            </option>
            {forms.map((item) => (
              <option key={item.name} value={item.name}>
                {item.title}
              </option>
            ))}
            {config.tool && !tool ? <option value={config.tool}>{config.tool}</option> : null}
          </NativeSelect>
        )}
      </SettingField>
      <ArgumentProblems />
      {tool?.fields.map((field) => (
        <ArgumentField
          key={`${tool.name}.${field.name}`}
          field={field}
          value={args[field.name]}
          columns={columns}
          onChange={(value, typed) => setArg(field.name, value, typed)}
        />
      ))}
    </>
  );
}

/** What the API says about the settings as a whole, or about one that this form does not show. */
function ArgumentProblems() {
  return <ProblemLines problems={useProblemsAt("config.args")} />;
}
