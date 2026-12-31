import type { Scalar } from "@/lib/api/types";
import { formatCell, humanize, isLabelColumn } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Computed values by their names. A number stays in one piece, a text wraps. */
export function ScalarList({ scalars }: { scalars: readonly [string, Scalar][] }) {
  return (
    <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
      {scalars.map(([key, value]) => (
        <div
          key={key}
          className="flex min-w-0 items-baseline justify-between gap-3 border-b border-border py-1"
        >
          <dt className="min-w-0 wrap-break-word text-muted-foreground">{humanize(key)}</dt>
          <dd
            className={cn(
              "tabular shrink-0 font-medium",
              typeof value === "string" && "max-w-2/3 text-right wrap-break-word",
            )}
          >
            {formatCell(value, isLabelColumn(key))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function SubHeading({ children }: { children: string }) {
  return <p className="text-[13px] font-semibold text-muted-foreground">{children}</p>;
}
