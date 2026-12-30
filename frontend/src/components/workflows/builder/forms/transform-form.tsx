"use client";

import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import type { TransformOperation } from "@/lib/api/types";
import { columnsAfter, columnsFrom } from "@/lib/workflows/columns";
import { MAX_LENGTH } from "@/lib/workflows/limits";
import { ProblemLines, SettingField, SettingGroup } from "../field";
import { FiltersField } from "../filters-field";
import { IconButton, ListEditor, moved, replaced, without } from "../inputs";
import { EXPRESSION_HINT, MetricsField } from "../metrics-field";
import { useProblemsAt, useStepScope } from "../scope";
import { TableSelect } from "../table-select";
import { useListFocus } from "../use-list-focus";
import type { FormProps } from "./form-props";

type Op = TransformOperation["op"];

const OPERATIONS: Record<Op, { label: string; description: string }> = {
  filter: { label: "Filter rows", description: "Keep the rows that meet every condition." },
  calculate: {
    label: "Calculate a column",
    description: "Add a column that is worked out from others.",
  },
  select: { label: "Choose columns", description: "Keep some columns, in the order you want." },
  aggregate: {
    label: "Group and sum",
    description: "One row per group, with sums, averages or counts.",
  },
};

const OPS = Object.keys(OPERATIONS) as Op[];

function emptyOperation(op: Op): TransformOperation {
  switch (op) {
    case "filter":
      return { op, filters: [{ column: "", op: "eq", value: null }] };
    case "calculate":
      return { op, name: "", expression: "" };
    case "select":
      return { op, columns: [] };
    case "aggregate":
      return { op, group_by: [], metrics: [] };
  }
}

interface OperationProps {
  /** The operation as the API names it: `config.operations[0]`. */
  place: string;
  operation: TransformOperation;
  /** The columns of the table as this operation gets it. Undefined: not known. */
  columns: readonly string[] | undefined;
  onChange: (operation: TransformOperation, field?: string) => void;
}

function OperationFields({ place, operation, columns, onChange }: OperationProps) {
  switch (operation.op) {
    case "filter":
      return (
        <FiltersField
          label="Keep the rows where"
          place={`${place}.filters`}
          hint="A row stays when it meets every condition."
          value={operation.filters ?? []}
          columns={columns}
          onChange={(filters, field) => onChange({ ...operation, filters }, field)}
        />
      );
    case "calculate":
      return (
        <>
          <SettingField label="Name of the new column" place={`${place}.name`}>
            {(control) => (
              <Input
                {...control}
                autoComplete="off"
                maxLength={MAX_LENGTH.calculatedName}
                value={operation.name}
                onChange={(event) =>
                  onChange({ ...operation, name: event.target.value }, `${place}.name`)
                }
              />
            )}
          </SettingField>
          <SettingField
            label="Calculation"
            place={`${place}.expression`}
            hint={
              <>
                {EXPRESSION_HINT}
                {columns && columns.length > 0 ? ` Columns: ${columns.join(", ")}.` : null}
              </>
            }
          >
            {(control) => (
              <Input
                {...control}
                autoComplete="off"
                spellCheck={false}
                maxLength={MAX_LENGTH.expression}
                className="font-mono text-[13px]"
                value={operation.expression}
                onChange={(event) =>
                  onChange({ ...operation, expression: event.target.value }, `${place}.expression`)
                }
              />
            )}
          </SettingField>
        </>
      );
    case "select":
      return (
        <SettingGroup
          label="Columns to keep"
          place={`${place}.columns`}
          hint="The table keeps these columns, in this order."
        >
          <ListEditor
            noun="column"
            movable
            maxLength={MAX_LENGTH.column}
            items={operation.columns ?? []}
            options={columns}
            onChange={(next) => onChange({ ...operation, columns: next })}
          />
        </SettingGroup>
      );
    case "aggregate":
      return (
        <>
          <SettingGroup
            label="Group by"
            place={`${place}.group_by`}
            hint="One row for every combination of values in these columns."
          >
            <ListEditor
              noun="column"
              movable
              maxLength={MAX_LENGTH.column}
              items={operation.group_by ?? []}
              options={columns}
              onChange={(group_by) => onChange({ ...operation, group_by })}
            />
          </SettingGroup>
          <MetricsField
            label="For each group, calculate"
            place={`${place}.metrics`}
            hint="Each group also gets the number of its rows, in a column called rows."
            value={operation.metrics ?? []}
            columns={columns}
            onChange={(metrics, field) => onChange({ ...operation, metrics }, field)}
          />
        </>
      );
  }
}

interface OperationCardProps extends OperationProps {
  number: number;
  count: number;
  onMove: (by: number) => void;
  onRemove: () => void;
}

function OperationCard({ number, count, onMove, onRemove, ...props }: OperationCardProps) {
  const title = OPERATIONS[props.operation.op].label;
  // What the API says about the operation as a whole, or about a part that the form does not show.
  const problems = useProblemsAt(props.place);
  const { heading: Heading } = useStepScope();
  const id = useId();
  return (
    <li
      data-row="operation"
      aria-label={`Operation ${number}: ${title}`}
      aria-describedby={problems.length > 0 ? `${id}-problems` : undefined}
      className="rounded-md border border-border bg-card"
    >
      <div className="flex items-center gap-1 border-b border-border bg-surface py-1 pr-1 pl-3">
        <Heading className="min-w-0 flex-1 text-sm leading-6 font-medium wrap-break-word">
          <span className="tabular text-muted-foreground">{number}.</span> {title}
        </Heading>
        <IconButton
          label={`Move operation ${number} up`}
          data-act="operation-up"
          idle={number === 1}
          onClick={() => onMove(-1)}
        >
          <ArrowUp aria-hidden="true" />
        </IconButton>
        <IconButton
          label={`Move operation ${number} down`}
          data-act="operation-down"
          idle={number === count}
          onClick={() => onMove(1)}
        >
          <ArrowDown aria-hidden="true" />
        </IconButton>
        <IconButton
          label={`Remove operation ${number}`}
          data-act="operation-remove"
          onClick={onRemove}
        >
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <div data-row-body className="space-y-4 p-3">
        <ProblemLines id={`${id}-problems`} problems={problems} />
        <OperationFields {...props} />
      </div>
    </li>
  );
}

/** A step that changes a table: operations that are applied one after another. */
export function TransformForm({ step, onChange }: FormProps<"transform">) {
  const { steps, sources } = useStepScope();
  const [box, focus] = useListFocus("operation");
  // Whether the menu closes because an operation was added: the focus then goes into it.
  const added = useRef(false);
  const { config } = step;
  const operations = config.operations ?? [];
  const start = columnsFrom(steps, config.input, sources);
  const set = (next: TransformOperation[], field?: string) =>
    onChange({ ...config, operations: next }, field);
  // The columns before each operation are those that the operations above it leave.
  const before = (index: number) => columnsAfter(step, index, start);

  return (
    <>
      <TableSelect value={config.input} onChange={(input) => onChange({ ...config, input })} />
      <SettingGroup
        label="Operations"
        place="config.operations"
        hint="They are applied from top to bottom, each to what the one before left."
      >
        <div ref={box} className="flex min-w-0 flex-col gap-2">
          {operations.length > 0 ? (
            <ol className="space-y-3">
              {operations.map((operation, index) => (
                <OperationCard
                  key={index}
                  place={`config.operations[${index}]`}
                  number={index + 1}
                  count={operations.length}
                  operation={operation}
                  columns={before(index)}
                  onChange={(next, field) => set(replaced(operations, index, next), field)}
                  onMove={(by) => {
                    focus.moved(index, by);
                    set(moved(operations, index, by));
                  }}
                  onRemove={() => {
                    focus.removed();
                    set(without(operations, index));
                  }}
                />
              ))}
            </ol>
          ) : null}
          <div>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" data-act="operation-add">
                  <Plus aria-hidden="true" />
                  Add an operation
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="w-72 max-w-[calc(100vw-2rem)]"
                onCloseAutoFocus={(event) => {
                  if (!added.current) return;
                  added.current = false;
                  // On to the first field of the new operation, instead of back to the button.
                  event.preventDefault();
                  focus.focusLast();
                }}
              >
                {OPS.map((op) => (
                  <DropdownMenuItem
                    key={op}
                    className="flex-col items-start gap-0 py-2"
                    onSelect={() => {
                      added.current = true;
                      set([...operations, emptyOperation(op)]);
                    }}
                  >
                    <span className="font-medium">{OPERATIONS[op].label}</span>
                    <span className="text-xs leading-5 text-muted-foreground">
                      {OPERATIONS[op].description}
                    </span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </SettingGroup>
    </>
  );
}
