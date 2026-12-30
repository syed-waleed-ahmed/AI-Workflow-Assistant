"use client";

import { useEffect } from "react";
import type { Analysis, AnalysisEvent, AnalysisStatus } from "@/lib/api/types";
import { isActiveStatus } from "@/lib/api/types";
import { isMissing } from "@/lib/api/client";
import { useAnalysis, useAnalysisEvents } from "@/lib/query/hooks";

export interface AnalysisRun {
  turn: number;
  status: AnalysisStatus;
  error: string | null;
  events: readonly AnalysisEvent[];
  /** Whether the messages of a run that has ended are still being fetched. */
  refreshing: boolean;
  /** Set while the progress cannot be loaded; calling it tries again at once. */
  reconnect: (() => void) | null;
}

/**
 * The latest run of an analysis. The polled events are its freshest view; the detail query
 * catches up after the run has ended.
 */
export function useAnalysisRun(analysis: Analysis): AnalysisRun {
  const { isFetching, refetch } = useAnalysis(analysis.id);
  const progress = useAnalysisEvents(analysis.id);
  const polled = progress.data;
  const latest =
    polled !== undefined && polled.turn >= analysis.turn ? polled : { ...analysis, events: [] };

  // The run has ended but the cached detail still says it is running: fetch the final messages.
  // If its progress is gone, so is the analysis, and the detail query says so.
  const detailStale =
    (!isActiveStatus(latest.status) && isActiveStatus(analysis.status)) ||
    isMissing(progress.error);
  useEffect(() => {
    if (detailStale) void refetch();
  }, [detailStale, refetch]);

  return {
    turn: latest.turn,
    status: latest.status,
    error: latest.error,
    events: latest.events,
    refreshing: isFetching || detailStale,
    // One lost request is repeated within two seconds and not worth a message.
    reconnect: progress.isError || progress.failureCount > 1 ? () => void progress.refetch() : null,
  };
}
