"use client";

import { useEffect } from "react";
import type { Analysis, AnalysisEvent, AnalysisStatus } from "@/lib/api/types";
import { isActiveStatus } from "@/lib/api/types";
import { useAnalysis, useAnalysisEvents } from "@/lib/query/hooks";

export interface AnalysisRun {
  turn: number;
  status: AnalysisStatus;
  error: string | null;
  events: readonly AnalysisEvent[];
  /** Whether the messages of a run that has ended are still being fetched. */
  refreshing: boolean;
}

/**
 * The latest run of an analysis. The polled events are its freshest view; the detail query
 * catches up after the run has ended.
 */
export function useAnalysisRun(analysis: Analysis): AnalysisRun {
  const { isFetching, refetch } = useAnalysis(analysis.id);
  const polled = useAnalysisEvents(analysis.id).data;
  const latest =
    polled !== undefined && polled.turn >= analysis.turn ? polled : { ...analysis, events: [] };

  // The run has ended but the cached detail still says it is running: fetch the final messages.
  const detailStale = !isActiveStatus(latest.status) && isActiveStatus(analysis.status);
  useEffect(() => {
    if (detailStale) void refetch();
  }, [detailStale, refetch]);

  return {
    turn: latest.turn,
    status: latest.status,
    error: latest.error,
    events: latest.events,
    refreshing: isFetching || detailStale,
  };
}
