"use client";

import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { isMissing } from "@/lib/api/client";
import {
  approvalsApi,
  runsApi,
  workflowsApi,
  type PageParams,
  type RunParams,
  type WorkflowChanges,
} from "@/lib/api/endpoints";
import type { ApprovalList, Run, RunStatus, Workflow } from "@/lib/api/types";
import { isActiveRun } from "@/lib/api/types";
import {
  EVENTS_PAGE,
  hasMoved,
  mergeRunEvents,
  withProgress,
  type RunProgress,
} from "@/lib/workflows/run-progress";
import { useMe } from "./hooks";
import { queryKeys } from "./keys";

const RUN_POLL_MS = 1500;
/** A waiting run changes when a person answers or an analysis ends, which takes its time. */
const WAITING_POLL_MS = 5000;
const LIST_POLL_MS = 5000;
const APPROVALS_POLL_MS = 60_000;
const FAILED_POLL_MS = 15_000;

/** Whether this server has workflows. False until it is known. */
export function useWorkflowsEnabled(): boolean {
  return useMe().data?.workflows_enabled ?? false;
}

/* --------------------------------------------------------------------------- workflows */

export function useWorkflows(params: PageParams = {}) {
  return useQuery({
    queryKey: queryKeys.workflows(params),
    queryFn: () => workflowsApi.list(params),
    placeholderData: keepPreviousData,
    refetchInterval: ({ state }) =>
      state.data?.items.some((item) => isActiveRun(item.last_run?.status)) ? LIST_POLL_MS : false,
  });
}

export function useWorkflow(id: string) {
  return useQuery({ queryKey: queryKeys.workflow(id), queryFn: () => workflowsApi.get(id) });
}

export function useWorkflowVersions(id: string, enabled = true) {
  return useQuery({
    queryKey: queryKeys.workflowVersions(id),
    queryFn: () => workflowsApi.versions(id),
    enabled,
  });
}

export function useWorkflowVersion(id: string, number: number | null) {
  return useQuery({
    queryKey: queryKeys.workflowVersion(id, number ?? 0),
    queryFn: () => workflowsApi.version(id, number ?? 0),
    enabled: number !== null,
    // A published version never changes.
    staleTime: Infinity,
  });
}

/** The calculations of a compute step. They change only with a new release. */
export function useWorkflowTools() {
  return useQuery({
    queryKey: queryKeys.workflowTools,
    queryFn: workflowsApi.tools,
    staleTime: Infinity,
  });
}

/** The workflows to start from, asked for when they are shown. They change only with a new release. */
export function useWorkflowTemplates(shown: boolean) {
  return useQuery({
    queryKey: queryKeys.workflowTemplates,
    queryFn: workflowsApi.templates,
    enabled: shown,
    staleTime: Infinity,
  });
}

function storeWorkflow(queryClient: QueryClient, workflow: Workflow) {
  queryClient.setQueryData<Workflow>(queryKeys.workflow(workflow.id), workflow);
  void queryClient.invalidateQueries({ queryKey: queryKeys.workflowsLists });
}

export function useCreateWorkflow() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: workflowsApi.create,
    onSuccess: (workflow) => storeWorkflow(queryClient, workflow),
  });
}

export function useSaveWorkflow(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (changes: WorkflowChanges) => workflowsApi.save(id, changes),
    onSuccess: (workflow) => storeWorkflow(queryClient, workflow),
  });
}

export function usePublishWorkflow(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (revision: number) => workflowsApi.publish(id, revision),
    onSuccess: (workflow) => {
      storeWorkflow(queryClient, workflow);
      void queryClient.invalidateQueries({ queryKey: queryKeys.workflowVersions(id) });
    },
  });
}

export function useDeleteWorkflow() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => workflowsApi.remove(id),
    onSuccess: (_result, id) => {
      queryClient.removeQueries({ queryKey: queryKeys.workflow(id) });
      queryClient.removeQueries({ queryKey: queryKeys.workflowVersions(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.workflowsLists });
      void queryClient.invalidateQueries({ queryKey: queryKeys.runsLists });
      void queryClient.invalidateQueries({ queryKey: queryKeys.approvals });
      void queryClient.invalidateQueries({ queryKey: queryKeys.usage });
    },
  });
}

/* -------------------------------------------------------------------------------- runs */

export function useRuns(params: RunParams = {}, enabled = true) {
  return useQuery({
    queryKey: queryKeys.runs(params),
    queryFn: () => runsApi.list(params),
    enabled,
    placeholderData: keepPreviousData,
    refetchInterval: ({ state }) =>
      state.data?.items.some((item) => isActiveRun(item.status)) ? LIST_POLL_MS : false,
  });
}

function refreshLists(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: queryKeys.runsLists });
  void queryClient.invalidateQueries({ queryKey: queryKeys.workflowsLists });
  void queryClient.invalidateQueries({ queryKey: queryKeys.approvals });
}

/** What a run leaves behind elsewhere: analyses with their reports, and used storage. */
function refreshResults(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: queryKeys.analysesLists });
  void queryClient.invalidateQueries({ queryKey: queryKeys.reportsLists });
  void queryClient.invalidateQueries({ queryKey: queryKeys.usage });
}

async function readProgress(
  id: string,
  previous: RunProgress | undefined,
  signal: AbortSignal,
): Promise<RunProgress> {
  let progress = previous;
  for (;;) {
    const response = await runsApi.events(id, progress?.lastId ?? 0, signal);
    progress = mergeRunEvents(progress, response);
    if (response.events.length < EVENTS_PAGE) return progress;
  }
}

const pollPause = (status: RunStatus | undefined) =>
  status === "running" ? RUN_POLL_MS : status === "waiting" ? WAITING_POLL_MS : false;

/**
 * A run with its events, kept up to date while it is active.
 *
 * The polls bring only new events and the state of each step. The results of the steps, which
 * can be large, are read again only when a step got further.
 */
export function useRun(id: string) {
  const queryClient = useQueryClient();
  const detail = useQuery({ queryKey: queryKeys.run(id), queryFn: () => runsApi.get(id) });
  const progress = useQuery({
    queryKey: queryKeys.runEvents(id),
    queryFn: async ({ signal }) => {
      const key = queryKeys.runEvents(id);
      const previous = queryClient.getQueryData<RunProgress>(key);
      // Noted before the request, because the run itself may be read again meanwhile.
      const known = previous?.status ?? queryClient.getQueryData<Run>(queryKeys.run(id))?.status;
      const next = await readProgress(id, previous, signal);
      const run = queryClient.getQueryData<Run>(queryKeys.run(id));
      if (run && hasMoved(run, next)) {
        // A read that is still on its way ends first. Starting it again with every poll would keep
        // a slow connection from ever getting the results.
        void queryClient.invalidateQueries(
          { queryKey: queryKeys.run(id) },
          { cancelRefetch: false },
        );
      }
      if (known !== next.status) refreshLists(queryClient);
      if (isActiveRun(known) && !isActiveRun(next.status)) refreshResults(queryClient);
      return next;
    },
    refetchInterval: ({ state }) => {
      if (state.status === "error") return isMissing(state.error) ? false : FAILED_POLL_MS;
      const pause = pollPause(state.data?.status);
      if (pause) return pause;
      // The run has ended, but its results were read before that: ask until they are up to date.
      const read = queryClient.getQueryState<Run>(queryKeys.run(id));
      if (!read?.data || !state.data || !hasMoved(read.data, state.data)) return false;
      return read.status === "error" ? FAILED_POLL_MS : RUN_POLL_MS;
    },
    // The page of the run says itself that progress cannot be loaded.
    meta: { ownNotice: true },
    staleTime: 0,
    structuralSharing: false,
  });
  // After an answer or a retry, the run that the API returned is newer than the last poll.
  const newest = progress.dataUpdatedAt >= detail.dataUpdatedAt ? progress.data : undefined;
  return {
    detail,
    progress,
    run: detail.data && withProgress(detail.data, newest),
    events: progress.data?.events ?? [],
    /** Whether a step got further than its result, message or error that is shown. */
    outdated: Boolean(detail.data && newest && hasMoved(detail.data, newest)),
  };
}

/** Shows the answer of the API at once and lets the polls go on from there. */
function storeRun(queryClient: QueryClient, run: Run) {
  queryClient.setQueryData<Run>(queryKeys.run(run.id), run);
  void queryClient.invalidateQueries({ queryKey: queryKeys.runEvents(run.id) });
  refreshLists(queryClient);
}

/** Reads a run again after an action was refused, because then it is not in the state shown. */
function refreshRun(queryClient: QueryClient, id: string) {
  void queryClient.invalidateQueries({ queryKey: queryKeys.run(id) });
  void queryClient.invalidateQueries({ queryKey: queryKeys.runEvents(id) });
}

export function useStartRun(workflowId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => workflowsApi.run(workflowId),
    onSuccess: (run) => storeRun(queryClient, run),
  });
}

/** Runs the draft, or its steps up to `until`, with real data but without sending anything. */
export function useTestWorkflow(workflowId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: { revision: number; until?: string }) => workflowsApi.test(workflowId, body),
    onSuccess: (run) => storeRun(queryClient, run),
  });
}

export function useCancelRun(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => runsApi.cancel(id),
    onSuccess: (run) => storeRun(queryClient, run),
    onError: () => refreshRun(queryClient, id),
  });
}

export function useRetryRun(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ sendAgain }: { sendAgain: boolean }) => runsApi.retry(id, sendAgain),
    onSuccess: (run) => storeRun(queryClient, run),
    onError: () => refreshRun(queryClient, id),
  });
}

export function useConfirmDelivery(id: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (stepRunId: string) => runsApi.confirmDelivery(id, stepRunId),
    onSuccess: (run) => storeRun(queryClient, run),
    onError: () => refreshRun(queryClient, id),
  });
}

export function useDeleteRun() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => runsApi.remove(id),
    onSuccess: (_result, id) => {
      queryClient.removeQueries({ queryKey: queryKeys.run(id) });
      queryClient.removeQueries({ queryKey: queryKeys.runEvents(id) });
      refreshLists(queryClient);
      void queryClient.invalidateQueries({ queryKey: queryKeys.usage });
    },
  });
}

/* --------------------------------------------------------------------------- approvals */

/** The approvals that wait for an answer. The navigation shows how many there are. */
export function useApprovals() {
  const enabled = useWorkflowsEnabled();
  return useQuery({
    queryKey: queryKeys.approvals,
    queryFn: () => approvalsApi.list({ limit: 100 }),
    enabled,
    refetchInterval: APPROVALS_POLL_MS,
  });
}

interface Answer {
  id: string;
  /** The run that waits for the answer. */
  runId: string;
  decision: "approve" | "reject";
  comment?: string;
}

export function useDecide() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, decision, comment }: Answer) =>
      approvalsApi.decide(id, { decision, comment }),
    onSuccess: (run, { id }) => {
      // Gone at once, so that nobody answers it twice while the list is read again.
      queryClient.setQueryData<ApprovalList>(queryKeys.approvals, (list) => {
        const items = list?.items.filter((item) => item.id !== id);
        if (!list || !items || items.length === list.items.length) return list;
        return { items, total: list.total - 1 };
      });
      storeRun(queryClient, run);
    },
    // This person may have answered already in another tab, or cancelled the run.
    onError: (_error, { runId }) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.approvals });
      refreshRun(queryClient, runId);
    },
  });
}
