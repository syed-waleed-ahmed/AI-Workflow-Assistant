"use client";

import { ListChecks } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useRef } from "react";
import { PageContainer, PageHeader } from "@/components/common/page-header";
import { Pagination } from "@/components/common/pagination";
import { EmptyState, ErrorState } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import type { RunStatus } from "@/lib/api/types";
import { useRuns, useWorkflows } from "@/lib/query/workflow-hooks";
import { usePage } from "@/lib/use-page";
import { cn } from "@/lib/utils";
import { isRunStatus, RUN_STATUSES } from "@/lib/workflows/labels";
import { RunList } from "./run-list";

const PAGE_SIZE = 20;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

interface Filters {
  status: RunStatus | null;
  workflow: string | null;
}

/** The filters live in the address, so that a filtered list can be linked to and reloaded. */
function useFilters(): [Filters, (next: Filters) => void] {
  const params = useSearchParams();
  const status = params.get("status");
  const workflow = params.get("workflow");
  const setFilters = (next: Filters) => {
    const query = new URLSearchParams();
    if (next.status) query.set("status", next.status);
    if (next.workflow) query.set("workflow", next.workflow);
    const text = query.toString();
    window.history.replaceState(null, "", text ? `/app/runs?${text}` : "/app/runs");
  };
  return [
    {
      status: isRunStatus(status) ? status : null,
      workflow: workflow !== null && UUID.test(workflow) ? workflow : null,
    },
    setFilters,
  ];
}

function FilterBar({ filters, onChange }: { filters: Filters; onChange: (next: Filters) => void }) {
  const workflows = useWorkflows({ limit: 100 });
  const known = workflows.data?.items ?? [];
  const unknown = filters.workflow && !known.some((item) => item.id === filters.workflow);
  return (
    <div className="grid gap-3 sm:flex">
      <div className="flex flex-col gap-1.5 sm:w-44">
        <Label htmlFor="runs-status">State</Label>
        <NativeSelect
          id="runs-status"
          value={filters.status ?? ""}
          onChange={(event) => {
            const status = event.target.value;
            onChange({ ...filters, status: isRunStatus(status) ? status : null });
          }}
        >
          <option value="">All states</option>
          {Object.entries(RUN_STATUSES).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="flex min-w-0 flex-col gap-1.5 sm:w-72">
        <Label htmlFor="runs-workflow">Workflow</Label>
        <NativeSelect
          id="runs-workflow"
          value={filters.workflow ?? ""}
          onChange={(event) => onChange({ ...filters, workflow: event.target.value || null })}
        >
          <option value="">All workflows</option>
          {unknown ? (
            <option value={filters.workflow ?? ""}>
              {workflows.isPending ? "Loading…" : "A workflow that is not there"}
            </option>
          ) : null}
          {known.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </NativeSelect>
      </div>
    </div>
  );
}

/** Every run, newest first. */
export function RunsView() {
  const [filters, setFilters] = useFilters();
  const title = useRef<HTMLHeadingElement>(null);
  const { offset, setOffset, settle } = usePage(PAGE_SIZE, `${filters.status}/${filters.workflow}`);
  const runs = useRuns({
    limit: PAGE_SIZE,
    offset,
    status: filters.status ?? undefined,
    workflow_id: filters.workflow ?? undefined,
  });
  settle(runs);
  const filtered = filters.status !== null || filters.workflow !== null;

  let body: React.ReactNode;
  if (runs.isPending) {
    body = (
      <LoadingRegion label="Loading runs" className="space-y-2">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} className="h-14 w-full" />
        ))}
      </LoadingRegion>
    );
  } else if (runs.isLoadingError) {
    body = (
      <ErrorState
        error={runs.error}
        title="Your runs could not be loaded"
        onRetry={() => void runs.refetch()}
        retrying={runs.isFetching}
      />
    );
  } else if (runs.data.total === 0) {
    body = filtered ? (
      <EmptyState
        icon={ListChecks}
        title="No such runs"
        description="No run matches the chosen state and workflow."
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setFilters({ status: null, workflow: null });
              title.current?.focus();
            }}
          >
            Show all runs
          </Button>
        }
      />
    ) : (
      <EmptyState
        icon={ListChecks}
        title="No runs yet"
        description="Run a published workflow, and each of its steps can be followed and read here."
        action={
          <Button size="sm" asChild>
            <Link href="/app/workflows">Go to workflows</Link>
          </Button>
        }
      />
    );
  } else {
    body = (
      // The rows of the list before stay until the next one is there, but not as if they were it.
      <div
        aria-busy={runs.isPlaceholderData || undefined}
        className={cn("space-y-3", runs.isPlaceholderData && "opacity-60")}
      >
        <RunList items={runs.data.items} />
        <Pagination
          total={runs.data.total}
          limit={PAGE_SIZE}
          offset={offset}
          onOffsetChange={setOffset}
          noun="runs"
        />
      </div>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        titleRef={title}
        title="Runs"
        description="Every run of your workflows, newest first. Open one to see its steps, results and log."
      />
      <FilterBar filters={filters} onChange={setFilters} />
      {body}
    </PageContainer>
  );
}
