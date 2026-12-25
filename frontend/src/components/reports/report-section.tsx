import { createElement, useId, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Prose the model wrote: set in the serif, at a reading measure. */
export const PROSE = "max-w-[68ch] font-serif text-base leading-7 wrap-break-word";

/** A heading whose level depends on where the report is shown. */
export function Heading({
  level,
  className,
  children,
  id,
}: {
  level: number;
  className?: string;
  children: ReactNode;
  id?: string;
}) {
  return createElement(`h${Math.min(6, Math.max(1, level))}`, { className, id }, children);
}

export function Section({
  title,
  level,
  count,
  children,
  className,
}: {
  title: string;
  level: number;
  count?: number;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn("space-y-3", className)}>
      <Heading
        level={level}
        id={id}
        className="flex items-baseline gap-2 font-serif text-xl leading-7 font-semibold"
      >
        {title}
        {count !== undefined ? (
          <span className="tabular font-sans text-sm font-normal text-muted-foreground">
            {count}
          </span>
        ) : null}
      </Heading>
      {children}
    </section>
  );
}

export function NoteList({ notes }: { notes: readonly string[] }) {
  return (
    <ul className="list-disc space-y-1.5 pl-5 text-sm leading-6 text-muted-foreground marker:text-input">
      {notes.map((note, index) => (
        <li key={index} className="wrap-break-word">
          {note}
        </li>
      ))}
    </ul>
  );
}
