"use client";

import { Plus, Workflow } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { PageContainer, PageHeader } from "@/components/common/page-header";
import { Pagination } from "@/components/common/pagination";
import { EmptyState, ErrorState } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api/client";
import type { WorkflowSummary } from "@/lib/api/types";
import { useDeleteWorkflow, useWorkflows } from "@/lib/query/workflow-hooks";
import { useNow } from "@/lib/use-now";
import { usePage } from "@/lib/use-page";
import { NewWorkflowDialog } from "./new-workflow-dialog";
import { WorkflowRow } from "./workflow-row";

const PAGE_SIZE = 20;

/** Every workflow, the one that was changed last first. */
export function WorkflowsView() {
  const { offset, setOffset, settle } = usePage(PAGE_SIZE);
  const workflows = useWorkflows({ limit: PAGE_SIZE, offset });
  settle(workflows);
  const now = useNow(30_000);
  const remove = useDeleteWorkflow();
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState<WorkflowSummary | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const deleted = useRef(false);

  const newWorkflow = (
    <Button size="sm" onClick={() => setCreating(true)}>
      <Plus aria-hidden="true" />
      New workflow
    </Button>
  );

  const confirmDelete = () => {
    if (!deleting) return;
    remove.mutate(deleting.id, {
      onSuccess: () => {
        toast.success("Workflow deleted");
        deleted.current = true;
        setDeleting(null);
      },
      onError: (error) => {
        toast.error(errorMessage(error, "The workflow could not be deleted."));
        setDeleting(null);
      },
    });
  };

  let body: React.ReactNode;
  if (workflows.isPending) {
    body = (
      <LoadingRegion label="Loading workflows" className="space-y-2">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-20 w-full" />
        ))}
      </LoadingRegion>
    );
  } else if (workflows.isLoadingError) {
    body = (
      <ErrorState
        error={workflows.error}
        title="Your workflows could not be loaded"
        onRetry={() => void workflows.refetch()}
        retrying={workflows.isFetching}
      />
    );
  } else if (workflows.data.total === 0) {
    body = (
      <EmptyState
        icon={Workflow}
        title="No workflows yet"
        description="A workflow repeats the same steps on your data: get it, compute, check a condition, ask you, send a message."
        action={newWorkflow}
      />
    );
  } else {
    body = (
      <div className="space-y-3">
        <ul className="divide-y divide-border rounded-lg border border-border bg-card">
          {workflows.data.items.map((workflow) => (
            <WorkflowRow
              key={workflow.id}
              workflow={workflow}
              now={now}
              onDelete={() => {
                deleted.current = false;
                setDeleting(workflow);
              }}
            />
          ))}
        </ul>
        <Pagination
          total={workflows.data.total}
          limit={PAGE_SIZE}
          offset={offset}
          onOffsetChange={setOffset}
          noun="workflows"
        />
      </div>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        titleRef={title}
        title="Workflows"
        description="Steps that run on your data in a fixed order. A run uses the published version."
        actions={workflows.data?.total === 0 ? null : newWorkflow}
      />
      {body}
      <NewWorkflowDialog open={creating} onOpenChange={setCreating} />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => (open ? undefined : setDeleting(null))}
        title="Delete this workflow?"
        description={
          <>
            <span className="font-medium text-foreground">{deleting?.name}</span>, its published
            versions and all its runs will be permanently deleted. Analyses and reports that it made
            stay.
          </>
        }
        confirmLabel="Delete workflow"
        pending={remove.isPending}
        onConfirm={confirmDelete}
        onCloseAutoFocus={(event) => {
          // The row with the button that opened this is gone.
          if (!deleted.current) return;
          event.preventDefault();
          title.current?.focus();
        }}
      />
    </PageContainer>
  );
}
