import { ApiError, errorMessage } from "@/lib/api/client";
import type { WorkflowChanges } from "@/lib/api/endpoints";
import type { Workflow, WorkflowDefinition } from "@/lib/api/types";

/** What the builder edits. */
export interface Draft {
  name: string;
  description: string;
  definition: WorkflowDefinition;
}

export type SaveState =
  | { kind: "saved" | "unsaved" | "saving" }
  | { kind: "failed"; message: string }
  /** The workflow was saved elsewhere since it was opened here. */
  | { kind: "conflict" };

const SAVE_AFTER_MS = 1000;
const RETRY_AFTER_MS = 10_000;

export const draftOf = (workflow: Workflow): Draft => ({
  name: workflow.name,
  description: workflow.description,
  definition: workflow.definition,
});

/** The parts that differ. A name that is empty for the moment is not sent. */
function difference(draft: Draft, stored: Draft): Omit<WorkflowChanges, "revision"> {
  const changes: Omit<WorkflowChanges, "revision"> = {};
  if (draft.name.trim() && draft.name !== stored.name) changes.name = draft.name;
  if (draft.description !== stored.description) changes.description = draft.description;
  if (draft.definition !== stored.definition) changes.definition = draft.definition;
  return changes;
}

/**
 * Saves a draft a moment after the last change. One request is on its way at a time, because each
 * is based on the revision that the one before returned.
 */
export class DraftSaver {
  private draft: Draft;
  private stored: Draft;
  private revision: number;
  private state: SaveState = { kind: "saved" };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    workflow: Workflow,
    private readonly send: (changes: WorkflowChanges) => Promise<Workflow>,
  ) {
    this.draft = draftOf(workflow);
    this.stored = this.draft;
    this.revision = workflow.revision;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = (): SaveState => this.state;

  /** The draft as it is saved. Another object whenever something else is saved. */
  getStored = (): Draft => this.stored;

  /** The revision of the workflow that the last save, or the last version taken over, has. */
  get savedRevision(): number {
    return this.revision;
  }

  /** Whether something would be lost if the page closed now. */
  get isDirty(): boolean {
    return this.running !== null || Object.keys(difference(this.draft, this.stored)).length > 0;
  }

  change(draft: Draft): void {
    if (draft === this.draft) return;
    this.draft = draft;
    if (this.state.kind === "conflict") return;
    if (!this.isDirty) {
      clearTimeout(this.timer);
      this.set({ kind: "saved" });
      return;
    }
    if (!this.running) this.set({ kind: "unsaved" });
    this.schedule(SAVE_AFTER_MS);
  }

  /** Saves what is not saved yet and returns the revision. Throws when that is not possible. */
  async flush(): Promise<number> {
    clearTimeout(this.timer);
    while (this.isDirty) {
      this.running ??= this.store().finally(() => {
        this.running = null;
      });
      await this.running;
    }
    this.set({ kind: "saved" });
    return this.revision;
  }

  /** Continues from a newer version of the workflow: the one that others saved, or our own. */
  rebase(workflow: Workflow, keep: "theirs" | "ours"): void {
    this.revision = workflow.revision;
    this.stored = draftOf(workflow);
    if (keep === "theirs") this.draft = this.stored;
    this.set({ kind: this.isDirty ? "unsaved" : "saved" });
    this.tell();
    if (this.isDirty) this.schedule(0);
  }

  private async store(): Promise<void> {
    const draft = this.draft;
    this.set({ kind: "saving" });
    try {
      const changes = difference(draft, this.stored);
      const workflow = await this.send({ ...changes, revision: this.revision });
      this.revision = workflow.revision;
      this.stored = changes.name === undefined ? { ...draft, name: this.stored.name } : draft;
      this.tell();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        this.set({ kind: "conflict" });
      } else {
        this.set({ kind: "failed", message: errorMessage(error) });
        // A lost connection comes back. A refusal does not go away by asking again.
        if (error instanceof ApiError && error.isTransient) this.schedule(RETRY_AFTER_MS);
      }
      throw error;
    }
  }

  private schedule(pause: number): void {
    clearTimeout(this.timer);
    // The state says what went wrong.
    this.timer = setTimeout(() => void this.flush().catch(() => undefined), pause);
  }

  private set(state: SaveState): void {
    if (state.kind === this.state.kind && state.kind !== "failed") return;
    this.state = state;
    this.tell();
  }

  private tell(): void {
    for (const listener of this.listeners) listener();
  }
}
