"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { SaveState as State } from "@/lib/workflows/draft-saver";

export const CHANGED_ELSEWHERE = "This workflow was changed in another tab or window.";

/** What a screen reader is told. Null: nothing new, the last thing said still holds. */
function settled(state: State): string | null {
  switch (state.kind) {
    case "saved":
      return "All changes are saved.";
    case "failed":
      return `Not saved: ${state.message}`;
    case "conflict":
      return `Not saved: ${CHANGED_ELSEWHERE}`;
    default:
      return null;
  }
}

interface SaveStateProps {
  state: State;
  /** Saves again now. */
  onRetry: () => void;
  /** Opens the choice between the two versions. */
  onResolve: () => void;
}

/**
 * Whether the draft is saved. The text on screen follows every change. A screen reader hears
 * only what has come to rest, and only when that differs from what it heard last: a failure, and
 * that all is saved again afterwards. So nothing is read out while somebody types.
 */
export function SaveState({ state, onRetry, onResolve }: SaveStateProps) {
  const [spoken, setSpoken] = useState(() => settled(state));
  const now = settled(state);
  if (now !== null && now !== spoken) setSpoken(now);

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm leading-6">
      <span role="status" className="sr-only">
        {spoken}
      </span>
      {state.kind === "saved" ? <span className="text-muted-foreground">Saved</span> : null}
      {state.kind === "unsaved" || state.kind === "saving" ? (
        <span className="text-muted-foreground">Saving…</span>
      ) : null}
      {state.kind === "failed" ? (
        <>
          <span className="min-w-0 wrap-break-word text-destructive-text">
            <span className="font-medium">Not saved:</span> {state.message}
          </span>
          <Button variant="link" size="sm" onClick={onRetry}>
            Try again
          </Button>
        </>
      ) : null}
      {state.kind === "conflict" ? (
        <>
          <span className="min-w-0 wrap-break-word text-destructive-text">
            <span className="font-medium">Not saved:</span> {CHANGED_ELSEWHERE}
          </span>
          <Button variant="link" size="sm" onClick={onResolve}>
            Choose a version
          </Button>
        </>
      ) : null}
    </div>
  );
}
