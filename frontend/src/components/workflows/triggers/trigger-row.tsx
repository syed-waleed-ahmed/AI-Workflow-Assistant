"use client";

import {
  Clock,
  FileUp,
  Loader2,
  Pencil,
  RefreshCw,
  Trash2,
  TriangleAlert,
  Webhook,
  type LucideIcon,
} from "lucide-react";
import { DateTime } from "@/components/common/date-time";
import { TextLink } from "@/components/common/links";
import { RunStatusBadge } from "@/components/runs/run-status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api/client";
import type { Trigger, TriggerKind } from "@/lib/api/types";
import { formatRelative } from "@/lib/format";
import { useChangeTrigger } from "@/lib/query/trigger-hooks";
import { TRIGGER_INFO, triggerTitle } from "@/lib/workflows/triggers";

const KIND_ICONS: Record<TriggerKind, LucideIcon> = {
  schedule: Clock,
  webhook: Webhook,
  dataset: FileUp,
};

/** The buttons of a row that lead to another view, and get the focus when the list comes back. */
export type RowAction = "change" | "rotate" | "delete";

interface TriggerRowProps {
  trigger: Trigger;
  now: number;
  onAction: (action: RowAction) => void;
}

/** One trigger of the list: what starts the run, whether it is on, what it did last, and what to do. */
export function TriggerRow({ trigger, now, onAction }: TriggerRowProps) {
  const toggle = useChangeTrigger(trigger.workflow_id);
  const title = triggerTitle(trigger);
  const KindIcon = KIND_ICONS[trigger.kind];
  const last = trigger.last_run;
  const turn = trigger.enabled ? "Switch off" : "Switch on";

  return (
    <li className="space-y-2 px-4 py-3">
      <div className="space-y-1">
        <h3 className="text-sm leading-6 font-medium wrap-break-word">{title}</h3>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5 text-muted-foreground">
          <Badge tone="neutral">
            <KindIcon aria-hidden="true" />
            {TRIGGER_INFO[trigger.kind].label}
          </Badge>
          <Badge tone={trigger.enabled ? "accent" : "outline"}>
            {trigger.enabled ? "On" : "Off"}
          </Badge>
          {trigger.kind === "schedule" && trigger.enabled && trigger.next_at ? (
            <span>
              Next run <DateTime iso={trigger.next_at} />
            </span>
          ) : null}
          {trigger.kind === "webhook" ? (
            <span>
              {trigger.require_signature === false
                ? "Takes requests without a signature"
                : "Takes signed requests only"}
            </span>
          ) : null}
        </p>
        {trigger.note ? (
          <p className="flex items-start gap-1.5 text-sm leading-5 text-warning-text">
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 wrap-break-word">{trigger.note}</span>
          </p>
        ) : null}
        {last ? (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm leading-5 text-muted-foreground">
            <span>
              Started a run{" "}
              <time dateTime={last.created_at}>{formatRelative(last.created_at, now)}</time>
            </span>
            <RunStatusBadge status={last.status} />
            <TextLink href={`/app/runs/${last.id}`}>Open the run</TextLink>
          </p>
        ) : (
          <p className="text-sm leading-5 text-muted-foreground">Has not started a run yet.</p>
        )}
        {/* Always there, so that a screen reader says when the switch did not work. */}
        <p role="status" className="text-sm leading-5 wrap-break-word text-destructive-text">
          {toggle.isError
            ? errorMessage(toggle.error, "The trigger could not be switched. Please try again.")
            : null}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <Button
          variant="outline"
          size="sm"
          aria-label={`${turn}: ${title}`}
          // Busy, not disabled: a disabled button drops the focus, and with it the place of
          // whoever uses the keyboard.
          aria-disabled={toggle.isPending || undefined}
          aria-busy={toggle.isPending || undefined}
          onClick={() => {
            if (!toggle.isPending) toggle.mutate({ id: trigger.id, enabled: !trigger.enabled });
          }}
        >
          {toggle.isPending ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
          {turn}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Change: ${title}`}
          data-focus={`change:${trigger.id}`}
          onClick={() => onAction("change")}
        >
          <Pencil aria-hidden="true" />
          Change
        </Button>
        {trigger.kind === "webhook" ? (
          <Button
            variant="ghost"
            size="sm"
            aria-label={`New address: ${title}`}
            data-focus={`rotate:${trigger.id}`}
            onClick={() => onAction("rotate")}
          >
            <RefreshCw aria-hidden="true" />
            New address
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Delete trigger: ${title}`}
          title="Delete trigger"
          data-focus={`delete:${trigger.id}`}
          className="text-muted-foreground hover:bg-destructive-soft hover:text-destructive-text"
          onClick={() => onAction("delete")}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
    </li>
  );
}
