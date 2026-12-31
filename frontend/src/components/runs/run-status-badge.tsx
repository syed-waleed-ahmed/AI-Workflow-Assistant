import { Ban, Check, CircleAlert, Hourglass, Loader2 } from "lucide-react";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import type { RunStatus } from "@/lib/api/types";
import { RUN_STATUSES } from "@/lib/workflows/labels";

const LOOK: Record<RunStatus, { tone: BadgeTone; icon: typeof Check }> = {
  running: { tone: "accent", icon: Loader2 },
  waiting: { tone: "accent", icon: Hourglass },
  succeeded: { tone: "success", icon: Check },
  failed: { tone: "danger", icon: CircleAlert },
  cancelled: { tone: "outline", icon: Ban },
};

export function RunStatusBadge({ status }: { status: RunStatus }) {
  const { tone, icon: Icon } = LOOK[status];
  return (
    <Badge tone={tone}>
      <Icon className={status === "running" ? "animate-spin" : undefined} aria-hidden="true" />
      {RUN_STATUSES[status]}
    </Badge>
  );
}
