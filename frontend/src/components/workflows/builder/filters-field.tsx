"use client";

import { Plus, X } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect } from "@/components/ui/input";
import type { FilterCondition } from "@/lib/api/types";
import {
  FILTER_OPS,
  filterTexts,
  filterValue,
  filterValueFor,
  takesOf,
} from "@/lib/workflows/form-values";
import { ProblemLines, SettingGroup } from "./field";
import { ColumnInput, IconButton, ListEditor, replaced, without } from "./inputs";
import { useProblemsAt } from "./scope";
import { useListFocus } from "./use-list-focus";

interface RowProps {
  /** The row as the API names it: `config.operations[0].filters[1]`. */
  place: string;
  number: number;
  filter: FilterCondition;
  columns: readonly string[] | undefined;
  onChange: (filter: FilterCondition, field?: string) => void;
  onRemove: () => void;
}

/** The two ends of "between". One end alone is no value yet, so it is kept here until both are there. */
function Range({ filter, onChange }: Pick<RowProps, "filter" | "onChange">) {
  const [partial, setPartial] = useState<readonly [string, string] | null>(null);
  const stored = filterTexts(filter.value);
  const [low, high] = partial ?? [stored[0] ?? "", stored[1] ?? ""];
  const set = (ends: readonly [string, string]) => {
    const value = filterValue(filter.op, ends);
    setPartial(value === null ? ends : null);
    onChange({ ...filter, value }, "value");
  };
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Input
        aria-label="From"
        placeholder="From"
        value={low}
        onChange={(event) => set([event.target.value, high])}
      />
      <Input
        aria-label="To"
        placeholder="To"
        value={high}
        onChange={(event) => set([low, event.target.value])}
      />
    </div>
  );
}

function FilterRow({ place, number, filter, columns, onChange, onRemove }: RowProps) {
  const id = useId();
  const problems = useProblemsAt(place);
  const takes = takesOf(filter.op);
  const invalid = problems.some((item) => item.level === "error") || undefined;
  return (
    <li data-row="condition" className="space-y-2 rounded-md border border-border p-2.5">
      <div
        role="group"
        aria-label={`Condition ${number}`}
        aria-describedby={problems.length > 0 ? `${id}-problems` : undefined}
        className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 @xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_auto]"
      >
        <ColumnInput
          aria-label="Column"
          aria-invalid={invalid}
          value={filter.column}
          columns={columns}
          onChange={(column) => onChange({ ...filter, column }, "column")}
        />
        <NativeSelect
          aria-label="Comparison"
          className="col-span-2 @xl:col-span-1 @xl:col-start-2 @xl:row-start-1"
          value={filter.op}
          onChange={(event) => {
            const op = event.target.value as FilterCondition["op"];
            onChange({ ...filter, op, value: filterValueFor(op, filter.value) });
          }}
        >
          {FILTER_OPS.map((item) => (
            <option key={item.op} value={item.op}>
              {item.label}
            </option>
          ))}
          {FILTER_OPS.some((item) => item.op === filter.op) ? null : (
            <option value={filter.op}>{filter.op}</option>
          )}
        </NativeSelect>
        {takes === "one" || takes === "two" ? (
          <div className="col-span-2 min-w-0 @xl:col-span-1 @xl:col-start-3 @xl:row-start-1">
            {takes === "one" ? (
              <Input
                aria-label="Value"
                aria-invalid={invalid}
                placeholder="Value"
                value={filterTexts(filter.value)[0] ?? ""}
                onChange={(event) =>
                  onChange(
                    { ...filter, value: filterValue(filter.op, [event.target.value]) },
                    "value",
                  )
                }
              />
            ) : (
              <Range filter={filter} onChange={onChange} />
            )}
          </div>
        ) : null}
        <IconButton
          label={`Remove condition ${number}`}
          data-act="condition-remove"
          className="col-start-2 row-start-1 @xl:col-start-4"
          onClick={onRemove}
        >
          <X aria-hidden="true" />
        </IconButton>
      </div>
      {takes === "many" ? (
        <ListEditor
          noun="value"
          items={filterTexts(filter.value)}
          onChange={(items) => onChange({ ...filter, value: filterValue(filter.op, items) })}
        />
      ) : null}
      <ProblemLines id={`${id}-problems`} problems={problems} />
    </li>
  );
}

interface FiltersFieldProps {
  label: string;
  /** The list as the API names it: `config.operations[0].filters`. */
  place: string;
  hint?: ReactNode;
  required?: boolean;
  value: readonly FilterCondition[];
  /** `field` names what is typed in, so that a word is one change to take back. */
  onChange: (filters: FilterCondition[], field?: string) => void;
  columns: readonly string[] | undefined;
}

/** Conditions on the rows of a table. A row stays when it meets every one of them. */
export function FiltersField({
  label,
  place,
  hint,
  required,
  value,
  onChange,
  columns,
}: FiltersFieldProps) {
  const [box, focus] = useListFocus("condition");
  return (
    <SettingGroup label={label} place={place} hint={hint} required={required}>
      <div ref={box} className="flex min-w-0 flex-col gap-2">
        {value.length > 0 ? (
          <ul className="space-y-2">
            {value.map((filter, index) => (
              <FilterRow
                key={index}
                place={`${place}[${index}]`}
                number={index + 1}
                filter={filter}
                columns={columns}
                onChange={(next, field) =>
                  onChange(
                    replaced(value, index, next),
                    field ? `${place}[${index}].${field}` : undefined,
                  )
                }
                onRemove={() => {
                  focus.removed();
                  onChange(without(value, index));
                }}
              />
            ))}
          </ul>
        ) : null}
        <div>
          <Button
            variant="outline"
            size="sm"
            data-act="condition-add"
            onClick={() => {
              focus.added();
              onChange([...value, { column: "", op: "eq", value: null }]);
            }}
          >
            <Plus aria-hidden="true" />
            Add a condition
          </Button>
        </div>
      </div>
    </SettingGroup>
  );
}
