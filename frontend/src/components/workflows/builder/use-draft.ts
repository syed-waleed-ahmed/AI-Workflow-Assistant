"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useReducer, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { workflowsApi } from "@/lib/api/endpoints";
import type { Workflow } from "@/lib/api/types";
import { queryKeys } from "@/lib/query/keys";
import { useSaveWorkflow } from "@/lib/query/workflow-hooks";
import { draftOf, DraftSaver, type Draft } from "@/lib/workflows/draft-saver";
import { editingReducer, startEditing } from "@/lib/workflows/editing";

/**
 * The draft of a workflow while it is open in the builder: every state it had here, the step
 * whose settings are shown, and the saver that stores each change a moment later.
 */
export function useDraft(workflow: Workflow) {
  const queryClient = useQueryClient();
  const save = useSaveWorkflow(workflow.id);
  // The saver outlives a page that is left, so that the last change still gets saved.
  const [saver] = useState(() => new DraftSaver(workflow, save.mutateAsync));
  const saveState = useSyncExternalStore(saver.subscribe, saver.getState, saver.getState);
  const stored = useSyncExternalStore(saver.subscribe, saver.getStored, saver.getStored);
  const [editing, dispatch] = useReducer(editingReducer, workflow, startEditing);
  const draft = editing.history.present;

  useEffect(() => saver.change(draft), [saver, draft]);

  // Somebody saved the workflow elsewhere while nothing here waited to be saved: this page
  // follows. With changes of its own it does not, and the next save says that there are two.
  useEffect(() => {
    if (workflow.revision <= saver.savedRevision || saver.isDirty) return;
    saver.rebase(workflow, "theirs");
    dispatch({ type: "edit", update: () => draftOf(workflow), field: null, now: Date.now() });
    toast.message("This workflow was changed in another tab or window.", {
      description: "This page shows the newest version now.",
    });
  }, [workflow, saver]);

  const edit = useCallback(
    (update: (draft: Draft) => Draft, field: string | null = null, select?: string | null) =>
      dispatch({ type: "edit", update, field, now: Date.now(), select }),
    [],
  );

  /**
   * Goes on from the newest version of the workflow. With "theirs" this page shows it, as one
   * change that can be taken back. With "ours" the draft of this page is saved over it.
   */
  const continueFrom = useCallback(
    async (keep: "theirs" | "ours") => {
      const id = workflow.id;
      const newest = await queryClient.fetchQuery({
        queryKey: queryKeys.workflow(id),
        queryFn: () => workflowsApi.get(id),
        staleTime: 0,
      });
      saver.rebase(newest, keep);
      if (keep === "theirs") edit(() => draftOf(newest));
    },
    [queryClient, saver, edit, workflow.id],
  );

  return {
    draft,
    selected: editing.selected,
    canUndo: editing.history.past.length > 0,
    canRedo: editing.history.future.length > 0,
    saver,
    saveState,
    /** Whether the steps on this page are other than the ones that are saved. */
    unsavedSteps: draft.definition !== stored.definition,
    edit,
    select: useCallback((id: string | null) => dispatch({ type: "select", id }), []),
    undo: useCallback(() => dispatch({ type: "undo" }), []),
    redo: useCallback(() => dispatch({ type: "redo" }), []),
    continueFrom,
  };
}

export type DraftEditor = ReturnType<typeof useDraft>;
