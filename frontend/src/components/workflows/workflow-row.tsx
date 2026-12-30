"use client";

import { Play, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { RunStatusBadge } from "@/components/runs/run-status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api/client";
import type { WorkflowSummary } from "@/lib/api/types";
import { formatRelative } from "@/lib/format";
import { useStartRun } from "@/lib/query/workflow-hooks";
import { useShown } from "@/lib/use-shown";

interface WorkflowRowProps {
  workflow: WorkflowSummary;
  now: number;
  onDelete: () => void;
}

/** One workflow of the list: what it is, which version runs, how the last run went, and Run. */
export function WorkflowRow({ workflow, now, onDelete }: WorkflowRowProps) {
  const router = useRouter();
  const shown = useShown();
  const start = useStartRun(workflow.id);
  // Busy until the page of the run is there, so that a double click does not start a second run.
  const [leaving, startLeaving] = useTransition();
  const starting = start.isPending || leaving;
  const { published_version: version, last_run: last } = workflow;

  const run = async () => {
    try {
      const started = await start.mutateAsync();
      const open = () => router.push(`/app/runs/${started.id}`);
      if (shown.current) startLeaving(open);
      else toast.success("Your run has started", { action: { label: "Open", onClick: open } });
    } catch (error) {
      toast.error(errorMessage(error, "The run could not be started. Please try again."));
    }
  };

  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-4 py-3 sm:flex-nowrap sm:px-5">
      <div className="min-w-0 flex-1 basis-full space-y-1 sm:basis-auto">
        <h2 className="text-sm leading-6 font-medium wrap-break-word">
          <Link
            href={`/app/workflows/${workflow.id}`}
            className="rounded-sm underline-offset-4 hover:underline"
          >
            {workflow.name}
          </Link>
        </h2>
        {workflow.description ? (
          <p className="line-clamp-2 text-sm leading-6 wrap-break-word text-muted-foreground">
            {workflow.description}
          </p>
        ) : null}
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 text-muted-foreground">
          {version === null ? (
            <Badge tone="outline">Draft</Badge>
          ) : (
            <Badge tone="neutral">Version {version}</Badge>
          )}
          {version !== null && workflow.has_unpublished_changes ? (
            <span>Unpublished changes</span>
          ) : null}
          {last ? (
            <Link
              href={`/app/runs/${last.id}`}
              className="inline-flex items-center gap-1.5 rounded-sm underline-offset-4 hover:text-foreground hover:underline"
            >
              Last run
              <RunStatusBadge status={last.status} />
              {formatRelative(last.created_at, now)}
            </Link>
          ) : (
            <span>Not run yet</span>
          )}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {version === null ? null : (
          <Button
            variant="outline"
            size="sm"
            aria-label={`Run: ${workflow.name}`}
            loading={starting}
            onClick={() => void run()}
          >
            {starting ? null : <Play aria-hidden="true" />}
            Run
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Delete workflow: ${workflow.name}`}
          className="text-muted-foreground hover:bg-destructive-soft hover:text-destructive-text"
          onClick={onDelete}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
    </li>
  );
}
