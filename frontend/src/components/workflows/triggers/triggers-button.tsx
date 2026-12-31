"use client";

import { Zap } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/components/ui/button";
import { useTriggers } from "@/lib/query/trigger-hooks";
import { useVisitState } from "@/lib/use-visit-state";
import { TriggersDialog } from "./triggers-dialog";

interface TriggersButtonProps {
  workflowId: string;
  /** Whether the workflow has a published version. Without one it cannot have a trigger. */
  published: boolean;
  /** Names of datasets that the steps of the workflow ask for. */
  datasetNames: readonly string[];
}

/** Opens the triggers of the workflow, and says how many of them are switched on. */
export function TriggersButton({ workflowId, published, datasetNames }: TriggersButtonProps) {
  const triggers = useTriggers(workflowId, { published });
  const [open, setOpen] = useVisitState(false);
  const button = useRef<HTMLButtonElement>(null);
  const on = triggers.data?.items.filter((trigger) => trigger.enabled).length ?? 0;
  return (
    <>
      <Button
        ref={button}
        variant="outline"
        size="sm"
        aria-haspopup="dialog"
        aria-label={on > 0 ? `Triggers, ${on} switched on` : "Triggers"}
        onClick={() => setOpen(true)}
      >
        <Zap aria-hidden="true" />
        Triggers
        {on > 0 ? (
          <span
            aria-hidden="true"
            className="rounded-sm bg-muted px-1.5 text-xs leading-5 text-muted-foreground tabular-nums"
          >
            {on}
          </span>
        ) : null}
      </Button>
      {open ? (
        <TriggersDialog
          workflowId={workflowId}
          published={published}
          datasetNames={datasetNames}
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
