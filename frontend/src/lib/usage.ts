import type { Usage } from "@/lib/api/types";

export type UsageTone = "primary" | "warning" | "danger";

/** How full an account limit is, and the tone that says so. */
export function usageLevel(used: number, limit: number): { percent: number; tone: UsageTone } {
  const percent = limit > 0 ? (used / limit) * 100 : 0;
  return { percent, tone: percent >= 100 ? "danger" : percent >= 80 ? "warning" : "primary" };
}

/** Whether no analysis is left for today. While the usage is unknown the API decides. */
export function dailyLimitReached(usage: Usage | undefined): boolean {
  return usage !== undefined && usage.analyses_today >= usage.daily_analysis_limit;
}
