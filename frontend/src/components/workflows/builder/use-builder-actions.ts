"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { ApiError, errorMessage } from "@/lib/api/client";
import type { Run, Workflow } from "@/lib/api/types";
import { queryKeys } from "@/lib/query/keys";
import { usePublishWorkflow, useStartRun, useTestWorkflow } from "@/lib/query/workflow-hooks";
import { useShown } from "@/lib/use-shown";
import type { DraftSaver } from "@/lib/workflows/draft-saver";

/** What is on its way. A test runs the whole draft, or its steps up to `until`. */
export type Action = { kind: "test"; until: string | null } | { kind: "publish" } | { kind: "run" };

interface Options {
  workflowId: string;
  saver: DraftSaver;
  /** Shows the list of problems and puts the focus on it. */
  onProblems: () => void;
  /** The draft cannot be saved because the workflow was changed elsewhere. */
  onConflict: () => void;
}

/**
 * Test, Publish and Run. A test and a publication work on the draft as it is saved, so both save
 * first. A run uses the published version, whatever the draft looks like.
 */
export function useBuilderActions({ workflowId, saver, onProblems, onConflict }: Options) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const shown = useShown();
  const [, startLeaving] = useTransition();
  const [action, setAction] = useState<Action | null>(null);
  // The same, known at once: the buttons stay in reach of the keyboard while something is on its
  // way, so a second press has to be passed over here.
  const running = useRef<Action | null>(null);
  useEffect(() => {
    running.current = action;
  }, [action]);
  /** False when something else is on its way already. */
  const begin = (next: Action): boolean => {
    if (running.current) return false;
    running.current = next;
    setAction(next);
    return true;
  };
  const { mutateAsync: startTest } = useTestWorkflow(workflowId);
  const { mutateAsync: publishDraft } = usePublishWorkflow(workflowId);
  const { mutateAsync: startRun } = useStartRun(workflowId);

  const reload = () => queryClient.invalidateQueries({ queryKey: queryKeys.workflow(workflowId) });

  /** Saves what is not saved yet. Null when that fails, and the person is told why. */
  const save = async (stopped: string): Promise<number | null> => {
    try {
      return await saver.flush();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) onConflict();
      else toast.error(stopped, { description: errorMessage(error) });
      return null;
    }
  };

  const refused = (error: unknown, fallback: string) => {
    toast.error(errorMessage(error, fallback));
    if (!(error instanceof ApiError)) return;
    if (error.code === "workflow_invalid") {
      // The API found problems that this page does not show yet, such as a connection that is gone.
      void reload();
      onProblems();
    } else if (error.code === "workflow_changed") {
      void reload();
    }
  };

  const open = (run: Run, started: string, description?: string) => {
    const go = () => router.push(`/app/runs/${run.id}`);
    if (shown.current) {
      // Busy until the page of the run is there, so that a second click does not start another.
      startLeaving(() => {
        go();
        setAction(null);
      });
      if (description) toast.message(started, { description });
    } else {
      setAction(null);
      toast.success(started, { description, action: { label: "Open", onClick: go } });
    }
  };

  const test = async (until: string | null) => {
    if (!begin({ kind: "test", until })) return;
    const revision = await save("The test did not start, because the last changes are not saved.");
    if (revision === null) return setAction(null);
    try {
      open(
        await startTest(until === null ? { revision } : { revision, until }),
        "The test has started",
      );
    } catch (error) {
      setAction(null);
      refused(error, "The test could not be started. Please try again.");
    }
  };

  const publish = async () => {
    if (!begin({ kind: "publish" })) return;
    try {
      const revision = await save("Nothing was published, because the last changes are not saved.");
      if (revision === null) return;
      const saved = queryClient.getQueryData<Workflow>(queryKeys.workflow(workflowId));
      if (saved?.problems.errors?.length) return onProblems();
      if (saved && !saved.has_unpublished_changes) {
        toast.message("There is nothing new to publish.", {
          description: `Version ${saved.published_version} has these steps already.`,
        });
        return;
      }
      const published = await publishDraft(revision);
      toast.success(`Version ${published.published_version} is published.`, {
        description: "Runs use it from now on.",
      });
    } catch (error) {
      refused(error, "The workflow could not be published. Please try again.");
    } finally {
      setAction(null);
    }
  };

  /** `unpublished`: whether the draft has changes that the published version does not have. */
  const run = async (unpublished: boolean) => {
    if (!begin({ kind: "run" })) return;
    try {
      const started = await startRun();
      const note = unpublished
        ? `It uses version ${started.version}. The changes made since then are not published.`
        : undefined;
      open(started, "Your run has started", note);
    } catch (error) {
      setAction(null);
      refused(error, "The run could not be started. Please try again.");
    }
  };

  return { action, test, publish, run };
}
