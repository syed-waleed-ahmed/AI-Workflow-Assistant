"use client";

import { useId, useRef, useState } from "react";
import { InlineError } from "@/components/common/states";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api/client";
import type { WorkflowDefinition, WorkflowStep } from "@/lib/api/types";
import { formatDateTime } from "@/lib/format";
import { useWorkflowVersion, useWorkflowVersions } from "@/lib/query/workflow-hooks";
import { useVisitState } from "@/lib/use-visit-state";
import { inOrder } from "@/lib/workflows/graph";
import { STEP_INFO, stepsOf } from "@/lib/workflows/steps";
import { compareWithDraft, differenceInWords } from "@/lib/workflows/versions";

interface VersionsProps {
  workflowId: string;
  /** The version that runs use. */
  published: number;
  /** The steps on this page, saved or not. */
  draft: readonly WorkflowStep[];
  /** Puts the steps of a version into the draft. The page takes that back with Undo. */
  onRestore: (definition: WorkflowDefinition, number: number) => void;
}

interface VersionsDialogProps extends VersionsProps {
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
}

/** One step of a version, with how the draft differs in it. */
function VersionStep({ step, index, mark }: { step: WorkflowStep; index: number; mark?: string }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 py-2 text-sm leading-6">
      <span className="w-5 shrink-0 text-right text-muted-foreground tabular-nums">
        {index + 1}
      </span>
      <span className="min-w-0 flex-1 wrap-break-word">
        <span className="font-medium">{step.name}</span>{" "}
        <span className="text-muted-foreground">· {STEP_INFO[step.type].label}</span>
      </span>
      {mark ? <Badge tone="outline">{mark}</Badge> : null}
    </li>
  );
}

/**
 * The published versions of a workflow: the steps of one, how the draft differs from it, and a
 * way to make it the draft again. Nothing here changes what runs use.
 */
function VersionsDialog({
  workflowId,
  published,
  draft,
  onRestore,
  onClose,
  onCloseAutoFocus,
}: VersionsDialogProps) {
  const id = useId();
  const versions = useWorkflowVersions(workflowId);
  const [chosen, setChosen] = useState(published);
  const version = useWorkflowVersion(workflowId, chosen);
  const steps = version.data ? inOrder(stepsOf(version.data.definition)) : [];
  const difference = version.data ? compareWithDraft(steps, draft) : null;
  const markOf = (step: WorkflowStep) =>
    difference?.missing.has(step.id)
      ? "Not in the draft"
      : difference?.changed.has(step.id)
        ? "Different in the draft"
        : undefined;

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>Versions</DialogTitle>
          <DialogDescription>
            Publishing stores a version that never changes. Runs use version {published}, the newest
            one.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${id}-version`}>Version</Label>
          <NativeSelect
            id={`${id}-version`}
            value={String(chosen)}
            onChange={(event) => setChosen(Number(event.target.value))}
          >
            {(versions.data?.items ?? [{ number: published, created_at: "" }]).map((item) => (
              <option key={item.number} value={item.number}>
                Version {item.number}
                {item.created_at ? `, published ${formatDateTime(item.created_at)}` : ""}
              </option>
            ))}
          </NativeSelect>
          {versions.isError ? (
            <InlineError>
              {errorMessage(versions.error, "The list of versions could not be loaded.")}{" "}
              <Button variant="link" size="sm" onClick={() => void versions.refetch()}>
                Try again
              </Button>
            </InlineError>
          ) : null}
        </div>

        <section aria-labelledby={`${id}-steps`} className="flex flex-col gap-2">
          <h3 id={`${id}-steps`} className="text-sm leading-5 font-medium">
            Steps of version {chosen}
          </h3>
          {version.isPending ? (
            <div role="status" aria-label="Loading the steps" className="space-y-2">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
            </div>
          ) : version.isError ? (
            <InlineError>
              {errorMessage(version.error, "This version could not be loaded.")}{" "}
              <Button variant="link" size="sm" onClick={() => void version.refetch()}>
                Try again
              </Button>
            </InlineError>
          ) : (
            <>
              <ol className="divide-y divide-border rounded-md border border-border">
                {steps.map((step, index) => (
                  <VersionStep key={step.id} step={step} index={index} mark={markOf(step)} />
                ))}
              </ol>
              {difference ? (
                <p className="text-sm leading-6 text-muted-foreground">
                  {differenceInWords(difference)}
                  {difference.added.length > 0
                    ? ` Only in the draft: ${difference.added.map((step) => step.name).join(", ")}.`
                    : ""}
                </p>
              ) : null}
            </>
          )}
        </section>

        {difference && !difference.same ? (
          <p className="text-xs leading-5 text-muted-foreground">
            Bringing a version back replaces the steps of the draft, and Undo takes that back. Runs
            use them once you publish, which stores a new version.
          </p>
        ) : null}
        <DialogFooter>
          {/* The cross at the top scrolls away with a long list. Its name is taken, so this is "Done". */}
          <Button variant="outline" onClick={onClose}>
            Done
          </Button>
          {version.data && difference && !difference.same ? (
            <Button
              onClick={() => {
                onRestore(version.data.definition, chosen);
                onClose();
              }}
            >
              Bring back as draft
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Opens the published versions of the workflow. */
export function VersionsButton(props: VersionsProps) {
  const [open, setOpen] = useVisitState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={button}
        variant="link"
        size="sm"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        Versions
      </Button>
      {open ? (
        <VersionsDialog
          {...props}
          onClose={() => setOpen(false)}
          // The dialog takes the focus before it can note what had it, so it is named here.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            button.current?.focus();
          }}
        />
      ) : null}
    </>
  );
}
