import Link from "next/link";
import { DateTime } from "@/components/common/date-time";
import type { RunSummary } from "@/lib/api/types";
import { triggerLabel, versionLabel } from "@/lib/workflows/labels";
import { Duration } from "./duration";
import { RunStatusBadge } from "./run-status-badge";

/**
 * Runs as rows, each a link to its page. On wide screens the facts stand in columns; on narrow
 * ones they follow each other below the name.
 */
export function RunList({ items }: { items: readonly RunSummary[] }) {
  return (
    <ul className="divide-y divide-border rounded-lg border border-border bg-card">
      {items.map((run) => (
        <li
          key={run.id}
          className="relative grid items-center gap-x-4 gap-y-1 px-4 py-3 transition-colors first:rounded-t-lg last:rounded-b-lg hover:bg-surface lg:grid-cols-[minmax(0,1fr)_6.5rem_5rem_7.5rem_11rem_5rem]"
        >
          <p className="min-w-0 text-sm font-medium">
            <Link
              href={`/app/runs/${run.id}`}
              className="after:absolute after:inset-0 after:rounded-[inherit] focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ring"
            >
              {/* Inside the cut-off name, the hidden words would stand past its end and widen the page. */}
              <span className="block truncate">{run.workflow_name}</span>
              <span className="sr-only">
                , run of <DateTime iso={run.created_at} />
              </span>
            </Link>
          </p>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 text-muted-foreground lg:contents">
            <span className="flex">
              <RunStatusBadge status={run.status} />
            </span>
            <span className="tabular">{versionLabel(run)}</span>
            {/* A test says so already. The empty cell keeps the columns. */}
            <span className="empty:hidden lg:empty:block">
              {run.is_test ? null : triggerLabel(run.trigger)}
            </span>
            <span className="tabular">
              <DateTime iso={run.created_at} />
            </span>
            <span className="lg:text-right">
              <span className="sr-only">Duration </span>
              <Duration from={run.created_at} to={run.finished_at} />
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}
