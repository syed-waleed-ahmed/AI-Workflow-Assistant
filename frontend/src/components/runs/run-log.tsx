import { DateTime } from "@/components/common/date-time";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import type { RunEvent } from "@/lib/api/types";

const LEVELS: Record<RunEvent["level"], { label: string; tone: BadgeTone }> = {
  info: { label: "Info", tone: "neutral" },
  warning: { label: "Warning", tone: "warning" },
  error: { label: "Error", tone: "danger" },
};

/** Everything that happened in a run, as it was written down at the time. */
export function RunLog({ events }: { events: readonly RunEvent[] }) {
  return (
    <section aria-labelledby="run-log" className="space-y-3">
      <h2 id="run-log" className="text-sm font-semibold">
        Log
      </h2>
      {events.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing has been written down yet.</p>
      ) : (
        <div
          role="region"
          aria-label="Log of the run"
          tabIndex={0}
          className="max-h-96 overflow-auto rounded-lg border border-border bg-card"
        >
          <ol className="divide-y divide-border">
            {events.map((event) => {
              const level = LEVELS[event.level];
              return (
                <li
                  key={event.id}
                  className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-2 text-sm leading-6 sm:flex-nowrap sm:px-5"
                >
                  <span className="tabular shrink-0 text-xs text-muted-foreground sm:w-40">
                    <DateTime iso={event.created_at} />
                  </span>
                  <span className="shrink-0 sm:w-16">
                    <Badge tone={level.tone}>{level.label}</Badge>
                  </span>
                  <span className="min-w-0 basis-full wrap-break-word sm:flex-1 sm:basis-auto">
                    {event.message}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}
