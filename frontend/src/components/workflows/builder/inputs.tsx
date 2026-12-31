"use client";

import { ArrowDown, ArrowUp, Plus, X } from "lucide-react";
import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input, NativeSelect } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { MAX_LENGTH } from "@/lib/workflows/limits";
import { useListFocus } from "./use-list-focus";

interface IconButtonProps extends Omit<
  ComponentProps<typeof Button>,
  "aria-label" | "size" | "disabled"
> {
  /** What the button does, with the thing it does it to: "Remove region". */
  label: string;
  /**
   * Has nothing to do right now, such as "move up" in the first row. It is dimmed and stays in
   * reach of the keyboard: a button that is switched off while it has the focus drops the focus.
   */
  idle?: boolean;
  children: ReactNode;
}

/** A small button that shows only an icon. */
export function IconButton({
  label,
  idle = false,
  onClick,
  className,
  children,
  ...props
}: IconButtonProps) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      aria-disabled={idle || undefined}
      onClick={idle ? undefined : onClick}
      className={cn("text-muted-foreground hover:text-foreground", className)}
      {...props}
    >
      {children}
    </Button>
  );
}

/** A list with one item taken out, or with one moved by `by` places. */
export const without = <Item,>(items: readonly Item[], index: number): Item[] =>
  items.filter((_, position) => position !== index);

export function moved<Item>(items: readonly Item[], index: number, by: number): Item[] {
  const target = index + by;
  const item = items[index];
  if (item === undefined || target < 0 || target >= items.length) return [...items];
  const rest = without(items, index);
  return [...rest.slice(0, target), item, ...rest.slice(target)];
}

export const replaced = <Item,>(items: readonly Item[], index: number, item: Item): Item[] =>
  items.map((other, position) => (position === index ? item : other));

type Control = Pick<
  ComponentProps<"input">,
  "id" | "aria-invalid" | "aria-describedby" | "aria-required"
> & {
  "aria-label"?: string;
};

interface ColumnInputProps extends Control {
  value: string;
  onChange: (column: string) => void;
  /** The columns of the table. Undefined or empty: not known, so the name is typed. */
  columns: readonly string[] | undefined;
  className?: string;
}

/** One column: chosen from the columns of the table where they are known, typed where not. */
export function ColumnInput({ value, onChange, columns, className, ...control }: ColumnInputProps) {
  if (!columns || columns.length === 0) {
    return (
      <Input
        {...control}
        className={className}
        value={value}
        autoComplete="off"
        placeholder="Name of the column"
        maxLength={MAX_LENGTH.column}
        onChange={(event) => onChange(event.target.value)}
      />
    );
  }
  return (
    <NativeSelect
      {...control}
      className={className}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">Choose a column</option>
      {columns.map((column) => (
        <option key={column} value={column}>
          {column}
        </option>
      ))}
      {value && !columns.includes(value) ? (
        <option value={value}>{value} (not in this table)</option>
      ) : null}
    </NativeSelect>
  );
}

interface ListEditorProps {
  items: readonly string[];
  onChange: (items: string[]) => void;
  /** What the list holds, for the names of its buttons: "column" or "value". */
  noun: string;
  /** What can be added. Undefined or empty: not known, so an item is typed. */
  options?: readonly string[];
  /** Whether the order says something, so that items can be moved. */
  movable?: boolean;
  /** The longest item that the API takes. */
  maxLength?: number;
}

/** A list of names: each can be removed, and moved where the order counts; new ones are added. */
export function ListEditor({
  items,
  onChange,
  noun,
  options,
  movable = false,
  maxLength,
}: ListEditorProps) {
  const [typed, setTyped] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const [box, focus] = useListFocus("item");
  const offered = options?.filter((option) => !items.includes(option)) ?? [];
  const chosen = options !== undefined && options.length > 0;
  const add = (item: string) => {
    if (!item.trim() || items.includes(item)) return;
    onChange([...items, item]);
    setTyped("");
  };
  const move = (index: number, by: number) => {
    focus.moved(index, by);
    onChange(moved(items, index, by));
  };
  return (
    <div ref={box} className="flex min-w-0 flex-col gap-2">
      {items.length > 0 ? (
        <ul className="divide-y divide-border rounded-md border border-border">
          {items.map((item, index) => (
            <li key={index} data-row="item" className="flex items-center gap-1 py-0.5 pr-1 pl-3">
              <span className="min-w-0 flex-1 text-sm leading-6 wrap-break-word">{item}</span>
              {movable ? (
                <>
                  <IconButton
                    label={`Move ${item} up`}
                    data-act="item-up"
                    idle={index === 0}
                    onClick={() => move(index, -1)}
                  >
                    <ArrowUp aria-hidden="true" />
                  </IconButton>
                  <IconButton
                    label={`Move ${item} down`}
                    data-act="item-down"
                    idle={index === items.length - 1}
                    onClick={() => move(index, 1)}
                  >
                    <ArrowDown aria-hidden="true" />
                  </IconButton>
                </>
              ) : null}
              <IconButton
                label={`Remove ${item}`}
                data-act="item-remove"
                onClick={() => {
                  focus.removed();
                  onChange(without(items, index));
                }}
              >
                <X aria-hidden="true" />
              </IconButton>
            </li>
          ))}
        </ul>
      ) : null}
      {chosen ? (
        // It stays when everything is chosen: taking it away under the focus would drop the focus.
        <NativeSelect
          aria-label={`Add a ${noun}`}
          data-act="item-add"
          value=""
          onChange={(event) => add(event.target.value)}
        >
          <option value="">
            {offered.length > 0 ? `Add a ${noun}…` : `Every ${noun} is in the list`}
          </option>
          {offered.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </NativeSelect>
      ) : (
        <div className="flex gap-2">
          <Input
            ref={input}
            aria-label={`Add a ${noun}`}
            data-act="item-add"
            value={typed}
            autoComplete="off"
            placeholder={`Type a ${noun}`}
            maxLength={maxLength}
            onChange={(event) => setTyped(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              add(typed);
            }}
          />
          <Button
            variant="outline"
            aria-disabled={!typed.trim() || undefined}
            onClick={() => {
              add(typed);
              // The next one is typed at once.
              input.current?.focus();
            }}
          >
            <Plus aria-hidden="true" />
            Add
          </Button>
        </div>
      )}
    </div>
  );
}
