"use client";

import { CircleAlert, Hourglass, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { pluralize } from "@/lib/format";
import { useApprovals, useRuns, useWorkflowsEnabled } from "@/lib/query/workflow-hooks";
import { useNow } from "@/lib/use-now";

const DAY_MS = 24 * 3600 * 1000;

interface Notice {
  text: string;
  href: string;
  action: string;
  icon: LucideIcon;
  look: string;
}

/** What needs a person: approvals that wait, and runs that failed lately. Nothing without either. */
export function WorkflowNotices() {
  const approvals = useApprovals();
  const failed = useRuns({ status: "failed", limit: 100 }, useWorkflowsEnabled());
  const now = useNow(60_000);

  const waiting = approvals.data?.total ?? 0;
  const { items: runs, total } = failed.data ?? { items: [], total: 0 };
  const lately = runs.filter(
    (run) => run.finished_at !== null && now - new Date(run.finished_at).getTime() < DAY_MS,
  );
  // The API lists a hundred at most, so there may be more.
  const atLeast = lately.length === runs.length && total > runs.length ? "At least " : "";
  const notices: Notice[] = [];
  if (waiting > 0) {
    notices.push({
      text: `${pluralize(waiting, "approval waits", "approvals wait")} for your answer`,
      href: "/app/approvals",
      action: "Answer",
      icon: Hourglass,
      look: "text-accent-text",
    });
  }
  if (lately.length > 0) {
    notices.push({
      text: `${atLeast}${pluralize(lately.length, "run has", "runs have")} failed in the last 24 hours`,
      href: lately.length === 1 ? `/app/runs/${lately[0]!.id}` : "/app/runs?status=failed",
      action: lately.length === 1 ? "Open the run" : "Show them",
      icon: CircleAlert,
      look: "text-destructive-text",
    });
  }
  if (notices.length === 0) return null;

  return (
    <ul
      aria-label="Workflows that need you"
      className="divide-y divide-border overflow-hidden rounded-lg border border-border"
    >
      {notices.map(({ text, href, action, icon: Icon, look }) => (
        <li key={href}>
          <Link
            href={href}
            className="flex items-center gap-3 px-4 py-2.5 text-sm leading-6 transition-colors hover:bg-surface focus-visible:-outline-offset-2"
          >
            <Icon className={`size-4 shrink-0 ${look}`} aria-hidden="true" />
            <span className="min-w-0 flex-1 font-medium">{text}</span>
            <span className="shrink-0 font-medium text-accent-text">{action}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
