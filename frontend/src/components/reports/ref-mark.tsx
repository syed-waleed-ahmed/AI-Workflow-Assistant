import { cn } from "@/lib/utils";

/**
 * The cross-reference mark: an evidence id on a tab with a solid left edge. A figure carries
 * it, and the computation it points to carries the same mark, so the two can be matched by eye.
 */
export const REF_MARK =
  "tabular inline-flex h-5 shrink-0 items-center rounded-[3px] border-l-2 pr-1.5 pl-1 text-xs leading-none font-semibold";

/** The mark on its own, for where it names a record rather than linking to one. */
export function RefMark({ id, className }: { id: string; className?: string }) {
  return (
    <span className={cn(REF_MARK, "border-primary bg-accent-soft text-accent-text", className)}>
      {id}
    </span>
  );
}
