import type { WorkflowStep } from "@/lib/api/types";
import { pluralize } from "@/lib/format";

/** Nothing that says something. The API fills such values in where a form left them out. */
function isEmpty(value: unknown): boolean {
  if (value === null || value === undefined || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  return typeof value === "object" && Object.keys(value).length === 0;
}

/** A value without its empty parts and with its keys in one order, so that two can be compared. */
function settled(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(settled);
  if (value === null || typeof value !== "object") return value;
  const parts = Object.entries(value)
    .map(([key, part]) => [key, settled(part)] as const)
    .filter(([, part]) => !isEmpty(part))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(parts);
}

/** Whether two values say the same once their empty parts are left out. */
export function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(settled(a)) === JSON.stringify(settled(b));
}

/** Whether two steps do the same: their name, their kind, what they run after and their settings. */
export function sameStep(a: WorkflowStep, b: WorkflowStep): boolean {
  return sameValue(a, b);
}

export interface Comparison {
  /** Ids of the steps of the version that the draft has in another form. */
  changed: ReadonlySet<string>;
  /** Ids of the steps of the version that the draft does not have. */
  missing: ReadonlySet<string>;
  /** The steps of the draft that the version does not have. */
  added: WorkflowStep[];
  /** Whether the draft has the steps of the version, each as it is there, and no other. */
  same: boolean;
}

/**
 * A published version beside the draft, step by step. A step is the same step when it has the
 * same id. The place of a step in the list does not count: the connections say what runs when.
 */
export function compareWithDraft(
  version: readonly WorkflowStep[],
  draft: readonly WorkflowStep[],
): Comparison {
  const now = new Map(draft.map((step) => [step.id, step]));
  const then = new Set(version.map((step) => step.id));
  const changed = new Set<string>();
  const missing = new Set<string>();
  for (const step of version) {
    const other = now.get(step.id);
    if (!other) missing.add(step.id);
    else if (!sameStep(step, other)) changed.add(step.id);
  }
  const added = draft.filter((step) => !then.has(step.id));
  return { changed, missing, added, same: changed.size + missing.size + added.length === 0 };
}

/** The difference between a version and the draft in one sentence. */
export function differenceInWords({ changed, missing, added, same }: Comparison): string {
  if (same) return "The draft has these steps as they are here.";
  const parts: string[] = [];
  if (changed.size > 0) {
    parts.push(`${pluralize(changed.size, "step is", "steps are")} different in the draft`);
  }
  if (missing.size > 0) {
    parts.push(`${pluralize(missing.size, "step is", "steps are")} not in the draft`);
  }
  if (added.length > 0) {
    parts.push(`the draft has ${pluralize(added.length, "step")} that this version does not have`);
  }
  const text =
    parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]!;
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}
