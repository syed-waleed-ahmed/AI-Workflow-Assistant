"use client";

import { createContext, useContext } from "react";
import { cn } from "@/lib/utils";
import { REF_MARK } from "./ref-mark";

interface EvidenceContextValue {
  /** Ids of the evidence records this report contains. */
  known: ReadonlySet<string>;
  /** Expands the record in the Methodology section and moves focus to it. */
  open: (id: string) => void;
}

export const EvidenceContext = createContext<EvidenceContextValue>({
  known: new Set(),
  open: () => undefined,
});

/** A citation: clicking it reveals the computation a figure came from. */
export function EvidenceChip({ id, className }: { id: string; className?: string }) {
  const { known, open } = useContext(EvidenceContext);
  if (!known.has(id)) {
    // A reference that resolves to nothing keeps its text but loses the solid edge.
    return (
      <span
        className={cn(
          REF_MARK,
          "border border-dashed border-input bg-transparent text-muted-foreground",
          className,
        )}
        title="This evidence record is not part of the report"
      >
        {id}
      </span>
    );
  }
  return (
    <button
      type="button"
      onClick={() => open(id)}
      aria-label={`Show evidence ${id}`}
      className={cn(
        REF_MARK,
        "border-primary bg-accent-soft text-accent-text transition-colors hover:bg-primary hover:text-primary-foreground",
        className,
      )}
    >
      {id}
    </button>
  );
}

export function EvidenceChips({ ids, className }: { ids: readonly string[]; className?: string }) {
  if (ids.length === 0) return null;
  return (
    <ul className={cn("flex flex-wrap items-center gap-1", className)} aria-label="Evidence">
      {ids.map((id) => (
        <li key={id} className="flex">
          <EvidenceChip id={id} />
        </li>
      ))}
    </ul>
  );
}
