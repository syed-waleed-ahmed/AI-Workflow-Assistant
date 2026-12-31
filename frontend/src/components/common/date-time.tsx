"use client";

import { formatDateTime } from "@/lib/format";
import { useHydrated } from "@/lib/use-browser-value";

const utcFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

/**
 * A timestamp in the viewer's time zone. Prerendered HTML cannot know that zone, so it shows
 * UTC and switches to local time once the page is running in the browser.
 */
export function DateTime({ iso, seconds = false }: { iso: string; seconds?: boolean }) {
  const hydrated = useHydrated();
  const date = new Date(iso);
  const text = Number.isNaN(date.getTime())
    ? iso
    : hydrated
      ? formatDateTime(iso, seconds)
      : `${utcFormat.format(date)} UTC`;
  return <time dateTime={iso}>{text}</time>;
}
