"use client";

import { type Query, useIsFetching, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { isMissing } from "@/lib/api/client";

/** A query on this page whose last refresh failed while its earlier data is still shown. */
function isOutdated(query: Query): boolean {
  const { status, data, error } = query.state;
  return (
    query.isActive() &&
    status === "error" &&
    data !== undefined &&
    !isMissing(error) &&
    !query.meta?.ownNotice
  );
}

/** Says that what is on screen could not be refreshed, instead of taking it away. */
export function RefreshNotice() {
  const queryClient = useQueryClient();
  const cache = queryClient.getQueryCache();
  const outdated = useSyncExternalStore(
    (notify) => cache.subscribe(notify),
    () => cache.getAll().some(isOutdated),
    () => false,
  );
  const refreshing = useIsFetching({ predicate: isOutdated }) > 0;
  return (
    <div role="status" data-print="hide" className="sticky top-14 z-20">
      {outdated ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b border-border bg-warning-soft px-4 py-2 text-sm text-warning-text sm:px-6">
          <p>This page could not be refreshed, so it may be out of date.</p>
          <Button
            variant="outline"
            size="sm"
            loading={refreshing}
            onClick={() => void queryClient.refetchQueries({ predicate: isOutdated })}
          >
            Try again
          </Button>
        </div>
      ) : null}
    </div>
  );
}
