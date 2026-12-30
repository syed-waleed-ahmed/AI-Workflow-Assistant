import type { NewTrigger, Trigger, TriggerChanges, TriggerKind } from "@/lib/api/types";

export const TRIGGER_KINDS: readonly TriggerKind[] = ["schedule", "webhook", "dataset"];

interface KindInfo {
  /** The name of the kind, for a badge. */
  label: string;
  /** What starts the run, as one of the choices for a new trigger. */
  choice: string;
  description: string;
}

export const TRIGGER_INFO: Record<TriggerKind, KindInfo> = {
  schedule: {
    label: "Schedule",
    choice: "A time that comes round",
    description: "Every hour, day, week or month, on the clocks of a time zone that you choose.",
  },
  webhook: {
    label: "Webhook",
    choice: "A request from another program",
    description:
      "It goes to an address that is made for this workflow. What the request contains is not handed to the run.",
  },
  dataset: {
    label: "New dataset",
    choice: "The upload of a dataset",
    description:
      "With a name that you give. A step that gets the newest dataset with that name works on the upload.",
  },
};

/** What a trigger is, in a few words: the heading of its row, and the name of its buttons. */
export function triggerTitle(trigger: Trigger): string {
  if (trigger.kind === "schedule") {
    const text = trigger.schedule_text;
    return text ? text.charAt(0).toUpperCase() + text.slice(1) : "A schedule that cannot be read";
  }
  if (trigger.kind === "webhook") {
    return trigger.address_hint ? `Webhook, address ending in ${trigger.address_hint}` : "Webhook";
  }
  return `Upload of a dataset named “${trigger.dataset_name ?? ""}”`;
}

/** What a form for an existing trigger changes: the one setting that belongs to its kind. */
export function changesOf(request: NewTrigger): TriggerChanges {
  if (request.kind === "schedule") return { schedule: request.schedule };
  if (request.kind === "dataset") return { dataset_name: request.dataset_name };
  return { require_signature: request.require_signature };
}
