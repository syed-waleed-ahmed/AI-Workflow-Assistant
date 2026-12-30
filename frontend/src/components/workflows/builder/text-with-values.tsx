"use client";

import { Braces } from "lucide-react";
import { useMemo, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input, Textarea } from "@/components/ui/input";
import { formatCell } from "@/lib/format";
import {
  describePath,
  optionAt,
  pathsIn,
  valueGroups,
  type ValueGroup,
  type ValueOption,
} from "@/lib/workflows/values";
import { SettingField } from "./field";
import { useStepScope } from "./scope";
import { ValuePicker } from "./value-picker";

/** What the step can use: the values of the steps before it, with those of the last run. */
export function useValueGroups(): ValueGroup[] {
  const { steps, step, outputs } = useStepScope();
  return useMemo(() => valueGroups(steps, step.id, outputs), [steps, step.id, outputs]);
}

/** A path in words, and what it was in the last run. Nothing for a path that is not on offer. */
export function PathInWords({ path, groups }: { path: string; groups: readonly ValueGroup[] }) {
  const option = optionAt(path, groups);
  if (!option) return null;
  return (
    <>
      {describePath(path, groups)}
      {option.example === undefined ? null : (
        <>
          {" · "}
          <span className="tabular">{formatCell(option.example)} in the last run</span>
        </>
      )}
    </>
  );
}

type TextElement = HTMLInputElement | HTMLTextAreaElement;

interface TextWithValuesProps {
  label: string;
  /** The field as the API names it in a problem, such as `config.message`. */
  place: string;
  value: string;
  onChange: (text: string) => void;
  /** One line, as for the subject of an email. */
  oneLine?: boolean;
  maxLength?: number;
  hint?: ReactNode;
}

/**
 * A text in which values of earlier steps can stand as `{{ path }}`. A value is put in at the
 * place of the cursor, and every value in the text is named below it in words.
 */
export function TextWithValues({
  label,
  place,
  value,
  onChange,
  oneLine = false,
  maxLength,
  hint,
}: TextWithValuesProps) {
  const groups = useValueGroups();
  const [picking, setPicking] = useState(false);
  const field = useRef<TextElement | null>(null);
  // Where the cursor was when the field was left for the picker.
  const selection = useRef<readonly [number, number] | null>(null);
  // Where it belongs once a value is in the text.
  const cursor = useRef<number | null>(null);

  const remember = (event: SyntheticEvent<TextElement>) => {
    const { selectionStart, selectionEnd } = event.currentTarget;
    selection.current = [selectionStart ?? value.length, selectionEnd ?? value.length];
  };
  const insert = (option: ValueOption) => {
    const [start, end] = selection.current ?? [value.length, value.length];
    const text = `{{ ${option.path} }}`;
    onChange(value.slice(0, start) + text + value.slice(end));
    cursor.current = start + text.length;
    selection.current = [cursor.current, cursor.current];
  };

  const used = [...new Set(pathsIn(value).map((path) => path.trim()))];
  const known = used.filter((path) => optionAt(path, groups));
  const shared = {
    value,
    maxLength,
    onSelect: remember,
    onBlur: remember,
  };
  return (
    <SettingField label={label} place={place} hint={hint}>
      {(control) => (
        <>
          {oneLine ? (
            <Input
              {...control}
              {...shared}
              ref={(element) => {
                field.current = element;
              }}
              onChange={(event) => onChange(event.target.value)}
            />
          ) : (
            <Textarea
              {...control}
              {...shared}
              rows={5}
              ref={(element) => {
                field.current = element;
              }}
              onChange={(event) => onChange(event.target.value)}
            />
          )}
          {groups.length > 0 ? (
            <div>
              <Button variant="outline" size="sm" onClick={() => setPicking(true)}>
                <Braces aria-hidden="true" />
                Insert a value
              </Button>
            </div>
          ) : (
            <p className="text-xs leading-5 text-muted-foreground">
              No step before this one has values that could stand in this text.
            </p>
          )}
          {known.length > 0 ? (
            <ul
              aria-label={`Values in: ${label}`}
              className="space-y-0.5 text-xs leading-5 text-muted-foreground"
            >
              {known.map((path) => (
                <li key={path} className="wrap-break-word">
                  <code className="font-mono text-foreground">{`{{ ${path} }}`}</code> is{" "}
                  <PathInWords path={path} groups={groups} />
                </li>
              ))}
            </ul>
          ) : null}
          <ValuePicker
            open={picking}
            onOpenChange={setPicking}
            groups={groups}
            onChoose={insert}
            onCloseAutoFocus={(event) => {
              const position = cursor.current;
              cursor.current = null;
              if (position === null || !field.current) return;
              // The person goes on writing where the value ends.
              event.preventDefault();
              field.current.focus();
              field.current.setSelectionRange(position, position);
            }}
          />
        </>
      )}
    </SettingField>
  );
}
