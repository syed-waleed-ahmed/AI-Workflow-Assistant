"use client";

import { useId, type ReactNode } from "react";

interface ChoiceCardProps {
  /** The name that the choices of one question share. */
  group: string;
  checked: boolean;
  onChoose: () => void;
  title: string;
  description: string;
  value?: string;
  autoFocus?: boolean;
  children?: ReactNode;
}

/**
 * One choice of several, with a sentence about it. Its title is the name of the choice and the
 * rest describes it, so a screen reader says the short name first instead of the whole card.
 */
export function ChoiceCard({
  group,
  checked,
  onChoose,
  title,
  description,
  value,
  autoFocus,
  children,
}: ChoiceCardProps) {
  const id = useId();
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-md border border-border px-3 py-2.5 has-checked:border-ring has-checked:bg-accent-soft">
      <input
        type="radio"
        name={group}
        value={value}
        checked={checked}
        autoFocus={autoFocus}
        onChange={onChoose}
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-about`}
        className="mt-1 accent-(--primary)"
      />
      <span className="min-w-0">
        <span id={`${id}-title`} className="block text-sm leading-5 font-medium">
          {title}
        </span>{" "}
        <span id={`${id}-about`} className="block">
          <span className="block text-sm leading-5 text-muted-foreground">{description}</span>{" "}
          {children}
        </span>
      </span>
    </label>
  );
}
