"use client";

import { useQueries, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { datasetsApi, runsApi } from "@/lib/api/endpoints";
import type { StepOutput, WorkflowStep } from "@/lib/api/types";
import { isActiveRun } from "@/lib/api/types";
import type { SourceColumns } from "@/lib/workflows/columns";
import { outputsOf } from "@/lib/workflows/values";
import { queryKeys } from "./keys";
import { useRuns } from "./workflow-hooks";

const RUN_POLL_MS = 5000;
const DATASET_STALE_MS = 5 * 60_000;

/**
 * The results of the newest run of a workflow, test runs included, for the steps that have not
 * changed since. The builder shows them beside the names of the values.
 */
export function useLastOutputs(
  workflowId: string,
  steps: readonly WorkflowStep[],
): ReadonlyMap<string, StepOutput> {
  const newest = useRuns({ workflow_id: workflowId, limit: 1 }).data?.items[0];
  const run = useQuery({
    queryKey: queryKeys.run(newest?.id ?? ""),
    queryFn: () => runsApi.get(newest?.id ?? ""),
    enabled: newest !== undefined,
    // The values of a run that is still going come step by step.
    refetchInterval: ({ state }) => (isActiveRun(state.data?.status) ? RUN_POLL_MS : false),
  });
  // A run of another workflow can stand under the same key for a moment after a change.
  const data = run.data?.workflow_id === workflowId && newest ? run.data : undefined;
  return useMemo(() => outputsOf(data, steps), [data, steps]);
}

/** The uploaded dataset that a step reads, if it reads one. */
function uploadedBy(step: WorkflowStep): string | null {
  if (step.type !== "get_data" || step.config.source !== "dataset") return null;
  return step.config.dataset_id ?? null;
}

/**
 * The columns of the steps that get data. Those of an uploaded dataset are read from the dataset.
 * Those of other sources are known only from the last run.
 */
export function useSourceColumns(
  steps: readonly WorkflowStep[],
  outputs: ReadonlyMap<string, StepOutput>,
): SourceColumns {
  const ids = useMemo(
    () => [...new Set(steps.flatMap((step) => uploadedBy(step) ?? []))].toSorted(),
    [steps],
  );
  // A list, so that it stays the same list while nothing in it changes.
  const lists = useQueries({
    queries: ids.map((id) => ({
      queryKey: queryKeys.dataset(id),
      queryFn: () => datasetsApi.get(id),
      staleTime: DATASET_STALE_MS,
    })),
    combine: (results) =>
      results.map((result) => result.data?.profile.columns.map((column) => column.name) ?? null),
  });
  return useMemo(() => {
    const columns = new Map<string, readonly string[]>();
    for (const step of steps) {
      if (step.type !== "get_data") continue;
      const dataset = uploadedBy(step);
      const read = dataset === null ? null : lists[ids.indexOf(dataset)];
      const known = read ?? outputs.get(step.id)?.table?.columns;
      if (known) columns.set(step.id, known);
    }
    return columns;
  }, [steps, ids, lists, outputs]);
}
