"use client";

import { Pencil, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { PageContainer, PageHeader } from "@/components/common/page-header";
import { EmptyState, ErrorState } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api/client";
import type { AnalystSetup } from "@/lib/api/types";
import { useDeleteSetup, useSetupOptions, useSetups, useSetupUses } from "@/lib/query/setup-hooks";
import { useWorkflowsEnabled } from "@/lib/query/workflow-hooks";
import { limitsInWords } from "@/lib/setups/form";
import { useVisitState } from "@/lib/use-visit-state";
import { whereUsed } from "@/lib/workflows/labels";
import { SetupDialog } from "./setup-dialog";

const WITHOUT_NAMES =
  "A workflow step that names it fails until you choose another set-up there, or none, and publish the workflow again.";

/** What deleting a set-up means for workflows: the ones that name it, by name where the API says. */
function WhatIsLost({ setup }: { setup: AnalystSetup }) {
  const uses = useSetupUses(setup.id);
  if (uses.isPending) return <p>Looking for the workflows that name it…</p>;
  // Without the names the warning still holds.
  if (uses.isError) return <p>{WITHOUT_NAMES}</p>;
  const { workflows } = uses.data;
  if (workflows.length === 0) return <p>No workflow names it.</p>;
  const running = workflows.some((use) => use.in_published);
  return (
    <>
      <p>
        {workflows.length === 1 ? "One workflow names it" : `${workflows.length} workflows name it`}
        :
      </p>
      <ul className="list-disc space-y-0.5 pl-5">
        {workflows.map((use) => (
          <li key={use.workflow_id}>
            <span className="font-medium text-foreground">{use.name}</span>, in {whereUsed(use)}
          </li>
        ))}
      </ul>
      <p>
        {running
          ? "A run fails at the step with this set-up until you choose another one there, or none, and publish the workflow again."
          : "A draft cannot be published until its step has another set-up, or none."}
      </p>
    </>
  );
}

interface SetupRowProps {
  setup: AnalystSetup;
  /** What it limits, in words, or nothing. */
  limits: string;
  /** Both get the button that was pressed, so that the focus can return to it. */
  onChange: (button: HTMLElement) => void;
  onDelete: (button: HTMLElement) => void;
}

function SetupRow({ setup, limits, onChange, onDelete }: SetupRowProps) {
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-4 py-3 sm:flex-nowrap sm:px-5">
      <div className="min-w-0 space-y-1">
        <h2 className="text-sm leading-5 font-medium break-words">{setup.name}</h2>
        {setup.instructions ? (
          <p className="line-clamp-3 text-sm leading-5 whitespace-pre-line text-muted-foreground">
            {setup.instructions}
          </p>
        ) : (
          <p className="text-sm leading-5 text-muted-foreground">No instructions.</p>
        )}
        {limits ? (
          <p className="tabular text-xs leading-5 text-muted-foreground">Limited to {limits}</p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Change: ${setup.name}`}
          onClick={(event) => onChange(event.currentTarget)}
        >
          <Pencil aria-hidden="true" />
          Change
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Delete set-up: ${setup.name}`}
          className="text-muted-foreground hover:bg-destructive-soft hover:text-destructive-text"
          onClick={(event) => onDelete(event.currentTarget)}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
    </li>
  );
}

/**
 * Every set-up of the account, by name. The dialogs are on the page only while they are open, and
 * they close when the person leaves it, so nothing that was typed into one outlives it.
 */
export function SetupsView() {
  const setups = useSetups();
  const options = useSetupOptions().data;
  const workflows = useWorkflowsEnabled();
  const remove = useDeleteSetup();
  const [creating, setCreating] = useVisitState(false);
  const [changing, setChanging] = useVisitState<AnalystSetup | null>(null);
  const [deleting, setDeleting] = useVisitState<AnalystSetup | null>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const creator = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  /** Back to the button of a row that opened a dialog, or to the page when the row is gone. */
  const returnToRow = (event: Event) => {
    event.preventDefault();
    (opener.current?.isConnected ? opener.current : title.current)?.focus();
  };

  /** Back to the button for a new set-up, wherever it is by then. */
  const returnToNew = (event: Event) => {
    event.preventDefault();
    (creator.current ?? title.current)?.focus();
  };

  // In the empty list at first, in the header from the first set-up on: never in both.
  const newSetup = (
    <Button ref={creator} size="sm" onClick={() => setCreating(true)}>
      <Plus aria-hidden="true" />
      New set-up
    </Button>
  );

  const confirmDelete = () => {
    if (!deleting) return;
    remove.mutate(deleting.id, {
      onSuccess: () => {
        toast.success("Set-up deleted");
        setDeleting(null);
      },
      onError: (error) => {
        toast.error(errorMessage(error, "The set-up could not be deleted."));
        setDeleting(null);
      },
    });
  };

  let body: ReactNode;
  if (setups.isPending) {
    body = (
      <LoadingRegion label="Loading set-ups" className="space-y-2">
        {Array.from({ length: 3 }, (_, index) => (
          <Skeleton key={index} className="h-20 w-full" />
        ))}
      </LoadingRegion>
    );
  } else if (setups.isLoadingError) {
    body = (
      <ErrorState
        error={setups.error}
        title="Your set-ups could not be loaded"
        onRetry={() => void setups.refetch()}
        retrying={setups.isFetching}
      />
    );
  } else if (setups.data.total === 0) {
    body = (
      <EmptyState
        icon={SlidersHorizontal}
        title="No set-ups yet"
        description="A set-up holds what you would otherwise repeat in every question: what your terms mean, what to look at, and who the report is for. It can also narrow the tools the analyst may use and how far it may go. You choose a set-up when you start an analysis."
        action={newSetup}
      />
    );
  } else {
    body = (
      <ul className="divide-y divide-border rounded-lg border border-border bg-card">
        {setups.data.items.map((setup) => (
          <SetupRow
            key={setup.id}
            setup={setup}
            limits={limitsInWords(setup, options)}
            onChange={(button) => {
              opener.current = button;
              setChanging(setup);
            }}
            onDelete={(button) => {
              opener.current = button;
              setDeleting(setup);
            }}
          />
        ))}
      </ul>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        titleRef={title}
        title="Set-ups"
        description="What the analyst keeps to when you start an analysis with one of them. The figures of a report are computed and checked in the same way with or without a set-up."
        actions={setups.data?.total === 0 ? null : newSetup}
      />
      {body}
      {creating ? (
        <SetupDialog
          setup={null}
          onClose={() => setCreating(false)}
          onCloseAutoFocus={returnToNew}
        />
      ) : null}
      {changing ? (
        <SetupDialog
          setup={changing}
          onClose={() => setChanging(null)}
          onCloseAutoFocus={returnToRow}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => (open ? undefined : setDeleting(null))}
        title="Delete this set-up?"
        description={
          <div className="space-y-2">
            <p>
              <span className="font-medium text-foreground">{deleting?.name}</span> will be
              permanently deleted. Analyses that were started with it keep the copy they took, and
              their reports go on saying what it was.
            </p>
            {workflows && deleting ? <WhatIsLost setup={deleting} /> : null}
          </div>
        }
        confirmLabel="Delete set-up"
        pending={remove.isPending}
        onConfirm={confirmDelete}
        onCloseAutoFocus={returnToRow}
      />
    </PageContainer>
  );
}
