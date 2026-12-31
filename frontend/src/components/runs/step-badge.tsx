import {
  Ban,
  Check,
  CircleAlert,
  CircleDashed,
  CircleQuestionMark,
  Clock,
  Hourglass,
  Loader2,
  Minus,
} from "lucide-react";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import type { StepRun } from "@/lib/api/types";
import { isRejected, isUncertain } from "@/lib/workflows/run-view";

interface Look {
  label: string;
  tone: BadgeTone;
  icon: typeof Check;
}

function lookOf(step: StepRun): Look {
  const approval = step.type === "approval";
  switch (step.status) {
    case "pending":
      return { label: "Not started", tone: "outline", icon: CircleDashed };
    case "queued":
      return { label: "Queued", tone: "neutral", icon: Clock };
    case "running":
      return { label: "Running", tone: "accent", icon: Loader2 };
    case "waiting":
      return {
        label: approval ? "Waits for an answer" : "Waits for the analysis",
        tone: "accent",
        icon: Hourglass,
      };
    case "succeeded":
      return { label: approval ? "Approved" : "Done", tone: "success", icon: Check };
    case "failed":
      return isUncertain(step)
        ? { label: "Not certain", tone: "warning", icon: CircleQuestionMark }
        : { label: "Failed", tone: "danger", icon: CircleAlert };
    case "skipped":
      return { label: "Skipped", tone: "outline", icon: Minus };
    case "cancelled":
      return { label: isRejected(step) ? "Rejected" : "Cancelled", tone: "outline", icon: Ban };
  }
}

/** How a step went. `short` is for the diagram, where the list beside it says what a step waits for. */
export function StepBadge({ step, short = false }: { step: StepRun; short?: boolean }) {
  const { label, tone, icon: Icon } = lookOf(step);
  return (
    <Badge tone={tone}>
      <Icon className={step.status === "running" ? "animate-spin" : undefined} aria-hidden="true" />
      {short && step.status === "waiting" ? "Waiting" : label}
    </Badge>
  );
}
