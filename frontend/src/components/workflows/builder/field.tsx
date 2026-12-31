"use client";

import { CircleAlert, TriangleAlert } from "lucide-react";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { Listed } from "@/lib/workflows/problems";
import { useProblemsAt } from "./scope";

/** What ties a control to its label, its hint and its problems. */
export interface ControlProps {
  id: string;
  "aria-invalid"?: true;
  "aria-describedby"?: string;
  "aria-required"?: true;
}

/**
 * The problems of a field or of a part of the form, in the words of the API. They are not
 * announced when they appear: they change with every save, in the middle of typing. A field
 * names them as its description instead.
 */
export function ProblemLines({ id, problems }: { id?: string; problems: readonly Listed[] }) {
  if (problems.length === 0) return null;
  return (
    <ul id={id} className="space-y-0.5 text-xs leading-5 font-medium">
      {problems.map(({ problem, level }, index) => {
        const Icon = level === "error" ? CircleAlert : TriangleAlert;
        return (
          <li
            key={index}
            className={cn(
              "flex items-start gap-1.5",
              level === "error" ? "text-destructive-text" : "text-warning-text",
            )}
          >
            <Icon className="mt-[3px] size-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 wrap-break-word">
              <span className="sr-only">{level === "error" ? "Problem:" : "Warning:"}</span>{" "}
              {problem.message}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function described(id: string, hint: ReactNode, problems: readonly Listed[]) {
  const ids = [hint ? `${id}-hint` : null, problems.length > 0 ? `${id}-problems` : null];
  return ids.filter(Boolean).join(" ") || undefined;
}

const REQUIRED = "text-xs leading-none text-muted-foreground";

const hasError = (problems: readonly Listed[]) =>
  problems.some((item) => item.level === "error") || undefined;

interface SettingFieldProps {
  label: string;
  /** The field as the API names it in a problem, such as `config.message`. */
  place?: string;
  hint?: ReactNode;
  /** Whether the step cannot do without it. Said beside the label. */
  required?: boolean;
  /** For a control whose label is clear from what stands around it, such as a row of a list. */
  hideLabel?: boolean;
  className?: string;
  children: (control: ControlProps) => ReactNode;
}

/** One setting: its label, its control, a hint and the problems that the API found in it. */
export function SettingField({
  label,
  place,
  hint,
  required = false,
  hideLabel = false,
  className,
  children,
}: SettingFieldProps) {
  const id = useId();
  const problems = useProblemsAt(place);
  const name = (
    <Label htmlFor={id} className={hideLabel ? "sr-only" : undefined}>
      {label}
    </Label>
  );
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      {required && !hideLabel ? (
        <div className="flex items-baseline gap-2">
          {name}
          {/* The control says it to a screen reader itself. */}
          <span aria-hidden="true" className={REQUIRED}>
            required
          </span>
        </div>
      ) : (
        name
      )}
      {children({
        id,
        "aria-invalid": hasError(problems),
        "aria-describedby": described(id, hint, problems),
        "aria-required": required || undefined,
      })}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs leading-5 wrap-break-word text-muted-foreground">
          {hint}
        </p>
      ) : null}
      <ProblemLines id={`${id}-problems`} problems={problems} />
    </div>
  );
}

interface SettingGroupProps {
  label: string;
  place?: string;
  hint?: ReactNode;
  /** Whether the step cannot do without it. Said beside the label, as a part of the name. */
  required?: boolean;
  /** Stands at the right of the label, such as a button that adds a row. */
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** Several controls that belong together, such as the rows of a list, with their problems. */
export function SettingGroup({
  label,
  place,
  hint,
  required = false,
  action,
  className,
  children,
}: SettingGroupProps) {
  const id = useId();
  const problems = useProblemsAt(place);
  return (
    <div
      role="group"
      aria-labelledby={required ? `${id}-label ${id}-required` : `${id}-label`}
      aria-describedby={described(id, hint, problems)}
      className={cn("flex min-w-0 flex-col gap-2", className)}
    >
      <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <span className="flex items-baseline gap-2">
          <span id={`${id}-label`} className="text-sm leading-none font-medium">
            {label}
          </span>
          {required ? (
            <span id={`${id}-required`} className={REQUIRED}>
              required
            </span>
          ) : null}
        </span>
        {action}
      </div>
      {hint ? (
        <p id={`${id}-hint`} className="text-xs leading-5 wrap-break-word text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {children}
      <ProblemLines id={`${id}-problems`} problems={problems} />
    </div>
  );
}

interface NameInputProps extends Omit<ComponentProps<"input">, "value" | "onChange" | "type"> {
  value: string;
  onChange: (name: string) => void;
  /** Shown while the field is empty, with the id of the element that carries it. */
  emptied: (hintId: string) => ReactNode;
}

/**
 * A name that cannot be empty. While the field is empty the last name stays, because the API
 * refuses a workflow in which something has no name, and nothing else would be saved either.
 */
export function NameInput({
  value,
  onChange,
  emptied,
  "aria-describedby": describedBy,
  ...props
}: NameInputProps) {
  const id = useId();
  const [typed, setTyped] = useState<string | null>(null);
  const empty = typed !== null;
  return (
    <>
      <Input
        {...props}
        value={typed ?? value}
        aria-describedby={
          [describedBy, empty ? `${id}-kept` : null].filter(Boolean).join(" ") || undefined
        }
        onChange={(event) => {
          const text = event.target.value;
          if (text.trim()) {
            setTyped(null);
            onChange(text);
          } else {
            setTyped(text);
          }
        }}
        onBlur={(event) => {
          setTyped(null);
          props.onBlur?.(event);
        }}
      />
      {empty ? emptied(`${id}-kept`) : null}
    </>
  );
}
