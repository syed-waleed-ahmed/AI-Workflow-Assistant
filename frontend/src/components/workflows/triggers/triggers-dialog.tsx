"use client";

import { Plus } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { ErrorState, InlineError } from "@/components/common/states";
import { Notice } from "@/components/connections/notice";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api/client";
import type { Trigger } from "@/lib/api/types";
import {
  useChangeTrigger,
  useCreateTrigger,
  useDeleteTrigger,
  useRotateTrigger,
  useTriggers,
} from "@/lib/query/trigger-hooks";
import { useNow } from "@/lib/use-now";
import { changesOf, triggerTitle } from "@/lib/workflows/triggers";
import { TriggerForm } from "./trigger-form";
import { TriggerRow, type RowAction } from "./trigger-row";
import { WebhookAddress } from "./webhook-address";

type View = { at: "list" } | { at: "new" } | { at: RowAction; trigger: Trigger };

interface ListViewProps {
  published: boolean;
  triggers: ReturnType<typeof useTriggers>;
  /** The button that led away from the list, as its `data-focus` names it. Null: the title. */
  focus: string | null;
  onNew: () => void;
  onAction: (action: RowAction, trigger: Trigger) => void;
  onClose: () => void;
}

/** The triggers of the workflow, and the way to a new one. */
function ListView({ published, triggers, focus, onNew, onAction, onClose }: ListViewProps) {
  const now = useNow(30_000);
  const root = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const wanted = useRef(focus);
  // When the list comes back from another view, the button that led there has the focus again.
  // It may be gone with its trigger: then the title has it.
  useEffect(() => {
    const buttons = root.current?.querySelectorAll<HTMLElement>("[data-focus]") ?? [];
    const button = Array.from(buttons).find((item) => item.dataset.focus === wanted.current);
    (button ?? title.current)?.focus();
  }, []);

  let body: ReactNode;
  if (!published) {
    body = (
      <Notice>
        <p>
          This workflow is not published yet, so there is no version that a trigger could start.
          Publish it, and then add a trigger here.
        </p>
      </Notice>
    );
  } else if (triggers.isPending) {
    body = (
      <LoadingRegion label="Loading triggers" className="space-y-2">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </LoadingRegion>
    );
  } else if (triggers.isLoadingError) {
    body = (
      <ErrorState
        error={triggers.error}
        title="The triggers could not be loaded"
        onRetry={() => void triggers.refetch()}
        retrying={triggers.isFetching}
        className="py-6"
      />
    );
  } else if (triggers.data.items.length === 0) {
    body = (
      <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm leading-6 text-muted-foreground">
        No triggers yet. A run starts only when you press “Run”.
      </p>
    );
  } else {
    const { items } = triggers.data;
    const sleeps = items.some((item) => item.kind === "schedule" && !item.schedules_exact);
    body = (
      <>
        {triggers.isRefetchError ? (
          <Notice tone="warning">
            <p>This list could not be refreshed, so it may be out of date.</p>
          </Notice>
        ) : null}
        <ul className="divide-y divide-border rounded-lg border border-border">
          {items.map((trigger) => (
            <TriggerRow
              key={trigger.id}
              trigger={trigger}
              now={now}
              onAction={(action) => onAction(action, trigger)}
            />
          ))}
        </ul>
        {sleeps ? (
          <p className="text-xs leading-5 text-muted-foreground">
            This server sleeps while nobody uses it. A schedule whose time falls into its sleep
            starts its run when the server wakes up, and the run says how late it is.
          </p>
        ) : null}
      </>
    );
  }

  return (
    <div ref={root} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle ref={title} tabIndex={-1}>
          Triggers
        </DialogTitle>
        <DialogDescription>
          A trigger starts a run of the published version without you: at a time that comes round,
          when a request arrives from another program, or when a dataset is uploaded.
        </DialogDescription>
      </DialogHeader>
      {body}
      <DialogFooter>
        {/* The cross at the top scrolls away with a long list. Its name is taken, so this is "Done". */}
        <Button variant="outline" onClick={onClose}>
          Done
        </Button>
        {published ? (
          <Button data-focus="new" onClick={onNew}>
            <Plus aria-hidden="true" />
            Add a trigger
          </Button>
        ) : null}
      </DialogFooter>
    </div>
  );
}

interface ConfirmViewProps {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  pending: boolean;
  /** What the API answered when it refused. */
  error: unknown;
  fallback: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Asks before something that cannot be undone, in the place of the list. */
function ConfirmView({
  title,
  children,
  confirmLabel,
  pending,
  error,
  fallback,
  onConfirm,
  onCancel,
}: ConfirmViewProps) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription asChild>
          <div className="space-y-2">{children}</div>
        </DialogDescription>
      </DialogHeader>
      {error ? <InlineError>{errorMessage(error, fallback)}</InlineError> : null}
      <DialogFooter>
        <Button variant="outline" autoFocus onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        <Button variant="destructive" onClick={onConfirm} loading={pending}>
          {confirmLabel}
        </Button>
      </DialogFooter>
    </>
  );
}

interface TriggersDialogProps {
  workflowId: string;
  /** Whether the workflow has a published version. */
  published: boolean;
  /** Names of datasets that the steps of the workflow ask for. */
  datasetNames: readonly string[];
  onClose: () => void;
  /** Puts the focus back on what opened the dialog. */
  onCloseAutoFocus: (event: Event) => void;
}

/**
 * The triggers of a workflow: the list, and in its place the form of one trigger, a question
 * before something that cannot be undone, or the address of a webhook, which is shown once. It
 * is on the page only while it is open, so nothing that it showed outlives it.
 */
export function TriggersDialog({
  workflowId,
  published,
  datasetNames,
  onClose,
  onCloseAutoFocus,
}: TriggersDialogProps) {
  const triggers = useTriggers(workflowId, { published, watching: true });
  const create = useCreateTrigger(workflowId);
  const change = useChangeTrigger(workflowId);
  const rotate = useRotateTrigger(workflowId);
  const remove = useDeleteTrigger(workflowId);
  const [view, setView] = useState<View>({ at: "list" });
  const [focus, setFocus] = useState<string | null>(null);

  const busy = create.isPending || change.isPending || rotate.isPending || remove.isPending;
  // A webhook that was just made, or that just got a new address: both are shown once.
  const made = create.data?.address ? create.data : rotate.data?.address ? rotate.data : null;
  const form = view.at === "new" || view.at === "change";

  /** Another view, without what the API said to the one before. */
  const go = (next: View) => {
    create.reset();
    change.reset();
    rotate.reset();
    remove.reset();
    setView(next);
  };
  /** Back to the list, with the focus on the button that led away from it. */
  const back = () => {
    setFocus(view.at === "list" || view.at === "new" ? "new" : `${view.at}:${view.trigger.id}`);
    go({ at: "list" });
  };

  let content: ReactNode;
  if (made) {
    content = <WebhookAddress created={made} replaced={made === rotate.data} onDone={back} />;
  } else if (view.at === "list") {
    content = (
      <ListView
        published={published}
        triggers={triggers}
        focus={focus}
        onNew={() => go({ at: "new" })}
        onAction={(at, trigger) => go({ at, trigger })}
        onClose={onClose}
      />
    );
  } else if (view.at === "new") {
    content = (
      <TriggerForm
        trigger={null}
        datasetNames={datasetNames}
        pending={create.isPending}
        refusal={create.error}
        onCancel={back}
        onSubmit={(request) =>
          create.mutate(request, {
            onSuccess: (created) => {
              // A webhook shows its address first, and goes back to the list from there.
              if (created.address) return;
              toast.success("Trigger added");
              back();
            },
          })
        }
      />
    );
  } else if (view.at === "change") {
    const { trigger } = view;
    content = (
      <TriggerForm
        trigger={trigger}
        datasetNames={datasetNames}
        pending={change.isPending}
        refusal={change.error}
        onCancel={back}
        onSubmit={(request) =>
          change.mutate(
            { id: trigger.id, ...changesOf(request) },
            {
              onSuccess: () => {
                toast.success("Trigger changed");
                back();
              },
            },
          )
        }
      />
    );
  } else if (view.at === "rotate") {
    const { trigger } = view;
    content = (
      <ConfirmView
        title="Replace the address of this webhook?"
        confirmLabel="Replace the address"
        pending={rotate.isPending}
        error={rotate.error}
        fallback="The address could not be replaced. Please try again."
        onCancel={back}
        onConfirm={() => rotate.mutate(trigger.id)}
      >
        <p>
          The webhook gets a new address and a new signing secret. The address ending in{" "}
          <span className="font-mono text-[13px] text-foreground">{trigger.address_hint}</span> and
          its secret stop working at once.
        </p>
        <p>Whatever sends requests to it needs the new ones before it can start a run again.</p>
      </ConfirmView>
    );
  } else {
    const { trigger } = view;
    content = (
      <ConfirmView
        title="Delete this trigger?"
        confirmLabel="Delete trigger"
        pending={remove.isPending}
        error={remove.error}
        fallback="The trigger could not be deleted. Please try again."
        onCancel={back}
        onConfirm={() =>
          remove.mutate(trigger.id, {
            onSuccess: () => {
              toast.success("Trigger deleted");
              back();
            },
          })
        }
      >
        <p>
          <span className="font-medium text-foreground">{triggerTitle(trigger)}</span> will no
          longer start a run. A run that it has started goes on.
        </p>
        {trigger.kind === "webhook" ? (
          <p>Its address stops working at once and cannot be brought back.</p>
        ) : null}
      </ConfirmView>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent
        className="max-w-xl"
        hideClose={made !== null}
        // The list puts the focus on its title itself: the first button of a row switches a
        // trigger off, and must not be what a key press reaches first.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={onCloseAutoFocus}
        // A form that is filled in, or an address that is shown once: a click next to the
        // dialog must not lose them.
        onInteractOutside={form || made ? (event) => event.preventDefault() : undefined}
        onEscapeKeyDown={(event) => {
          if (made) event.preventDefault();
          else if (view.at !== "list") {
            // From a form or a question, Escape leads back to the list.
            event.preventDefault();
            if (!busy) back();
          }
        }}
      >
        {content}
      </DialogContent>
    </Dialog>
  );
}
