"use client";

import { Plus, X } from "lucide-react";
import { useId, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect } from "@/components/ui/input";
import type { GroupMetric } from "@/lib/api/types";
import { AGGREGATIONS, type Calculation } from "@/lib/workflows/form-values";
import { ProblemLines, SettingGroup } from "./field";
import { ColumnInput, IconButton, replaced, without } from "./inputs";
import { useProblemsAt } from "./scope";
import { useListFocus } from "./use-list-focus";

const AGGS = Object.keys(AGGREGATIONS) as GroupMetric["agg"][];

interface ListProps<Row> {
  label: string;
  /** The list as the API names it, such as `config.operations[1].metrics`. */
  place: string;
  hint?: ReactNode;
  required?: boolean;
  value: readonly Row[];
  /** `field` names what is typed in, so that a word is one change to take back. */
  onChange: (rows: Row[], field?: string) => void;
}

interface RowProps<Row> {
  place: string;
  number: number;
  row: Row;
  onChange: (row: Row, field?: string) => void;
  onRemove: () => void;
}

function MetricRow({
  place,
  number,
  row,
  columns,
  onChange,
  onRemove,
}: RowProps<GroupMetric> & { columns: readonly string[] | undefined }) {
  const id = useId();
  const problems = useProblemsAt(place);
  return (
    <li data-row="calculation" className="space-y-1.5">
      <div
        role="group"
        aria-label={`Calculation ${number}`}
        aria-describedby={problems.length > 0 ? `${id}-problems` : undefined}
        className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2"
      >
        <NativeSelect
          aria-label="What to calculate"
          value={row.agg}
          onChange={(event) => onChange({ ...row, agg: event.target.value as GroupMetric["agg"] })}
        >
          {AGGS.map((agg) => (
            <option key={agg} value={agg}>
              {AGGREGATIONS[agg]}
            </option>
          ))}
          {AGGS.includes(row.agg) ? null : <option value={row.agg}>{row.agg}</option>}
        </NativeSelect>
        <ColumnInput
          aria-label="Of the column"
          value={row.column}
          columns={columns}
          onChange={(column) => onChange({ ...row, column }, "column")}
        />
        <IconButton
          label={`Remove calculation ${number}`}
          data-act="calculation-remove"
          onClick={onRemove}
        >
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <ProblemLines id={`${id}-problems`} problems={problems} />
    </li>
  );
}

/** What to calculate: a sum, an average and so on, each of one column. */
export function MetricsField({
  label,
  place,
  hint,
  required,
  value,
  onChange,
  columns,
}: ListProps<GroupMetric> & { columns: readonly string[] | undefined }) {
  const [box, focus] = useListFocus("calculation");
  return (
    <SettingGroup label={label} place={place} hint={hint} required={required}>
      <div ref={box} className="flex min-w-0 flex-col gap-2">
        {value.length > 0 ? (
          <ul className="space-y-2">
            {value.map((row, index) => (
              <MetricRow
                key={index}
                place={`${place}[${index}]`}
                number={index + 1}
                row={row}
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
            data-act="calculation-add"
            onClick={() => {
              focus.added();
              onChange([...value, { column: "", agg: "sum" }]);
            }}
          >
            <Plus aria-hidden="true" />
            Add a calculation
          </Button>
        </div>
      </div>
    </SettingGroup>
  );
}

/** How the expression of a calculated column is written. */
export const EXPRESSION_HINT =
  "Numbers and columns with + - * / and brackets, such as price * quantity. A column name with spaces goes between backticks: `unit price`.";

function CalculationRow({ place, number, row, onChange, onRemove }: RowProps<Calculation>) {
  const id = useId();
  const problems = useProblemsAt(place);
  return (
    <li data-row="calculated" className="space-y-1.5">
      <div
        role="group"
        aria-label={`Calculated column ${number}`}
        aria-describedby={problems.length > 0 ? `${id}-problems` : undefined}
        className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 @xl:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto]"
      >
        <Input
          aria-label="Name of the new column"
          placeholder="Name"
          autoComplete="off"
          value={row.name}
          onChange={(event) => onChange({ ...row, name: event.target.value }, "name")}
        />
        <Input
          aria-label="Calculation"
          placeholder="price * quantity"
          autoComplete="off"
          spellCheck={false}
          className="col-span-2 font-mono text-[13px] @xl:col-span-1 @xl:col-start-2 @xl:row-start-1"
          value={row.expression}
          onChange={(event) => onChange({ ...row, expression: event.target.value }, "expression")}
        />
        <IconButton
          label={`Remove calculated column ${number}`}
          data-act="calculated-remove"
          className="col-start-2 row-start-1 @xl:col-start-3"
          onClick={onRemove}
        >
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <ProblemLines id={`${id}-problems`} problems={problems} />
    </li>
  );
}

/** Columns that are calculated from others before a calculation runs. */
export function CalculationsField({
  label,
  place,
  hint,
  required,
  value,
  onChange,
}: ListProps<Calculation>) {
  const [box, focus] = useListFocus("calculated");
  return (
    <SettingGroup
      label={label}
      place={place}
      required={required}
      hint={
        <>
          {hint ? `${String(hint)} ` : null}
          {EXPRESSION_HINT}
        </>
      }
    >
      <div ref={box} className="flex min-w-0 flex-col gap-2">
        {value.length > 0 ? (
          <ul className="space-y-2">
            {value.map((row, index) => (
              <CalculationRow
                key={index}
                place={`${place}[${index}]`}
                number={index + 1}
                row={row}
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
            data-act="calculated-add"
            onClick={() => {
              focus.added();
              onChange([...value, { name: "", expression: "" }]);
            }}
          >
            <Plus aria-hidden="true" />
            Add a calculated column
          </Button>
        </div>
      </div>
    </SettingGroup>
  );
}
