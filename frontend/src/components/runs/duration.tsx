"use client";

import { formatDuration } from "@/lib/format";
import { useNow } from "@/lib/use-now";

/** The time between two moments, or up to now, counting, while there is no second one. */
export function Duration({ from, to }: { from: string; to: string | null }) {
  const now = useNow(1000, to === null);
  const seconds = ((to === null ? now : new Date(to).getTime()) - new Date(from).getTime()) / 1000;
  if (Number.isNaN(seconds)) return null;
  return (
    <span className="tabular">
      {to !== null && seconds < 1 ? "under 1s" : formatDuration(seconds)}
    </span>
  );
}
