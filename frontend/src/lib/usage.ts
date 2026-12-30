import type { Usage } from "@/lib/api/types";
import { formatDateTime } from "@/lib/format";

export type UsageTone = "primary" | "warning" | "danger";

/** How full an account limit is, and the tone that says so. */
export function usageLevel(used: number, limit: number): { percent: number; tone: UsageTone } {
  const percent = limit > 0 ? (used / limit) * 100 : 0;
  return { percent, tone: percent >= 100 ? "danger" : percent >= 80 ? "warning" : "primary" };
}

/** Why no analysis can start now, or null when one can. While the usage is unknown the API decides. */
export function analysisBlocked(usage: Usage | undefined): string | null {
  if (!usage) return null;
  if (usage.analyses_today >= usage.daily_analysis_limit) {
    return `You have used all ${usage.daily_analysis_limit} analyses available in a 24-hour period. Please try again later.`;
  }
  if (usage.analyses_available) return null;
  const from = usage.analyses_available_at;
  return `The AI model's daily allowance, which all accounts share, is used up for now. ${
    from ? `The next analysis can start from ${formatDateTime(from)}.` : "Please try again later."
  }`;
}
