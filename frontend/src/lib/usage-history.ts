import type { Chart, UsageHistory } from "@/lib/api/types";
import { formatDuration } from "@/lib/format";

/** The periods the page offers, in days. */
export const PERIODS = [7, 30, 90] as const;
export type Period = (typeof PERIODS)[number];
export const DEFAULT_PERIOD: Period = 30;

export function isPeriod(value: number): value is Period {
  return (PERIODS as readonly number[]).includes(value);
}

const dayFormat = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

/** "2026-12-31" as "Dec 31". The day is a day in UTC and must not move with the reader's zone. */
export function dayLabel(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? day : dayFormat.format(date);
}

/** A time that a step or a request took: milliseconds, then seconds, then minutes and more. */
export function formatElapsed(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return formatDuration(ms / 1000);
}

export interface TokenTotals {
  calls: number;
  failed: number;
  /** All tokens sent, the cached ones included. */
  prompt: number;
  cached: number;
  completion: number;
}

export function tokenTotals(history: UsageHistory): TokenTotals {
  const totals: TokenTotals = { calls: 0, failed: 0, prompt: 0, cached: 0, completion: 0 };
  for (const model of history.models) {
    totals.calls += model.calls;
    totals.failed += model.failed;
    totals.prompt += model.prompt_tokens;
    totals.cached += model.cached_tokens;
    totals.completion += model.completion_tokens;
  }
  return totals;
}

/** Whether anything at all is stored for the period. Without it the page shows no zeros. */
export function hasActivity(history: UsageHistory): boolean {
  return history.analyses.total > 0 || history.models.length > 0 || (history.runs?.total ?? 0) > 0;
}

/** Analyses, and runs where the server has workflows, for each day. */
export function activityChart(history: UsageHistory): Chart {
  const withRuns = history.runs !== null;
  return {
    type: "bar",
    title: withRuns ? "Analyses and workflow runs by day" : "Analyses by day",
    x_key: "day",
    x_label: "",
    y_label: "",
    series: [
      { key: "analyses", label: "Analyses" },
      ...(withRuns ? [{ key: "runs", label: "Workflow runs" }] : []),
    ],
    data: history.daily.map((day) => ({
      day: dayLabel(day.day),
      analyses: day.analyses,
      ...(withRuns ? { runs: day.runs } : {}),
    })),
  };
}

/** Tokens sent to the model and written by it, for each day. */
export function tokensChart(history: UsageHistory): Chart {
  return {
    type: "bar",
    title: "Tokens by day",
    x_key: "day",
    x_label: "",
    y_label: "",
    series: [
      { key: "sent", label: "Sent to the model" },
      { key: "written", label: "Written by the model" },
    ],
    data: history.daily.map((day) => ({
      day: dayLabel(day.day),
      sent: day.prompt_tokens,
      written: day.completion_tokens,
    })),
  };
}
