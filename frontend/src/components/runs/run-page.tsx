"use client";

import { Square, Trash2, Workflow } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { DateTime } from "@/components/common/date-time";
import { PageContainer, PageHeader } from "@/components/common/page-header";
import { ResourceError } from "@/components/common/resource-error";
import { RouteFallback } from "@/components/common/route-fallback";
import { Button } from "@/components/ui/button";
import { errorMessage, isMissing } from "@/lib/api/client";
import type { Run } from "@/lib/api/types";
import { isActiveRun } from "@/lib/api/types";
import { useCancelRun, useDeleteRun, useRun } from "@/lib/query/workflow-hooks";
import { useVisitState } from "@/lib/use-visit-state";
import { triggerLabel, versionLabel } from "@/lib/workflows/labels";
import { Duration } from "./duration";
import { RunLog } from "./run-log";
import { RunState } from "./run-state";
import { RunStatusBadge } from "./run-status-badge";
import { StepList } from "./step-list";

const RUNS = { href: "/app/runs", label: "Back to runs" };

interface RunActionsProps {
  run: Run;
  onCancelled: () => void;
  onDeleted: () => void;
}

function RunActions({ run, onCancelled, onDeleted }: RunActionsProps) {
  const cancel = useCancelRun(run.id);
  const remove = useDeleteRun();
  const [confirming, setConfirming] = useState(false);

  if (isActiveRun(run.status)) {
    const stopping = cancel.isPending || run.cancel_requested;
    return (
      <Button
        variant="outline"
        size="sm"
        loading={stopping}
        onClick={() =>
          cancel.mutate(undefined, {
            onSuccess: onCancelled,
            onError: (error) => toast.error(errorMessage(error, "The run could not be cancelled.")),
          })
        }
      >
        {stopping ? null : <Square aria-hidden="true" />}
        {stopping ? "Cancelling" : "Cancel run"}
      </Button>
    );
  }
  return (
    <>
      <Button variant="destructive-outline" size="sm" onClick={() => setConfirming(true)}>
        <Trash2 aria-hidden="true" />
        Delete run
      </Button>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Delete this run?"
        description="Its steps, results and log will be permanently deleted. Analyses and reports that it made stay."
        confirmLabel="Delete run"
        pending={remove.isPending}
        onConfirm={() =>
          remove.mutate(run.id, {
            onSuccess: () => {
              toast.success("Run deleted");
              onDeleted();
            },
            onError: (error) => {
              toast.error(errorMessage(error, "The run could not be deleted."));
              setConfirming(false);
            },
          })
        }
      />
    </>
  );
}

function RunFacts({ run }: { run: Run }) {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <RunStatusBadge status={run.status} />
      <span>{run.is_test ? "Test: nothing is sent" : versionLabel(run)}</span>
      {run.is_test ? null : <span>{triggerLabel(run.trigger)}</span>}
      <span>
        <DateTime iso={run.created_at} />
      </span>
      <span>
        {run.finished_at ? "Took " : "For "}
        <Duration from={run.created_at} to={run.finished_at} />
      </span>
    </span>
  );
}

function RunDetail({ runId, onDeleted }: { runId: string; onDeleted: () => void }) {
  const { detail, progress, run, events, outdated } = useRun(runId);
  const state = useRef<HTMLElement>(null);

  if (detail.isPending) return <RouteFallback label="Loading the run" />;
  const missing = isMissing(progress.error) ? progress : detail;
  if (!run || isMissing(missing.error)) {
    return <ResourceError query={missing} noun="run" back={RUNS} />;
  }
  // One lost request is repeated within two seconds and not worth a message.
  const lost = progress.isError || progress.failureCount > 1;
  return (
    <PageContainer>
      <PageHeader
        back={{ href: RUNS.href, label: "Runs" }}
        title={run.workflow_name}
        description={<RunFacts run={run} />}
        actions={
          <>
            <Button variant="outline" size="sm" asChild>
              <Link href={`/app/workflows/${run.workflow_id}`}>
                <Workflow aria-hidden="true" />
                Open the workflow
              </Link>
            </Button>
            <RunActions
              run={run}
              onCancelled={() => state.current?.focus()}
              onDeleted={onDeleted}
            />
          </>
        }
      />
      <RunState
        run={run}
        box={state}
        outdated={outdated}
        onReconnect={lost ? () => void progress.refetch() : null}
      />
      <StepList run={run} events={events} />
      <RunLog events={events} />
    </PageContainer>
  );
}

/** One run: where it stands, what waits for a decision, its steps and its log. */
export function RunPage({ runId }: { runId: string }) {
  const router = useRouter();
  // The queries of a deleted run would ask for it once more on the way to the list. Whoever comes
  // back to this page later is told that the run does not exist.
  const [deleted, setDeleted] = useVisitState(false);
  if (deleted) return <RouteFallback label="Loading your runs" />;
  return (
    <RunDetail
      runId={runId}
      onDeleted={() => {
        setDeleted(true);
        router.push("/app/runs");
      }}
    />
  );
}
