"use client";

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { triggersApi } from "@/lib/api/endpoints";
import type {
  CreatedTrigger,
  NewTrigger,
  Trigger,
  TriggerChanges,
  TriggerList,
} from "@/lib/api/types";
import { queryKeys } from "./keys";

/** While the list is on screen: a run that a trigger starts shows up without a reload. */
const WATCH_MS = 10_000;

interface TriggersOptions {
  /** Whether the workflow has a published version. Without one it cannot have a trigger. */
  published: boolean;
  /** The list is on screen, so it is read at once and kept up to date. */
  watching?: boolean;
}

/** The triggers of a workflow, the oldest first. */
export function useTriggers(workflowId: string, { published, watching = false }: TriggersOptions) {
  return useQuery({
    queryKey: queryKeys.triggers(workflowId),
    queryFn: () => triggersApi.list(workflowId),
    enabled: published,
    ...(watching ? { staleTime: 0, refetchInterval: WATCH_MS } : null),
  });
}

/** Puts a trigger that the API returned into the list of its workflow, in place of its older state. */
function storeTrigger(queryClient: QueryClient, trigger: Trigger) {
  const key = queryKeys.triggers(trigger.workflow_id);
  queryClient.setQueryData<TriggerList>(key, (list) => {
    if (!list) return list;
    const known = list.items.some((item) => item.id === trigger.id);
    const items = known
      ? list.items.map((item) => (item.id === trigger.id ? trigger : item))
      : [...list.items, trigger];
    return { items };
  });
  void queryClient.invalidateQueries({ queryKey: key });
}

/**
 * Without the address and the signing secret of a webhook. The answer of the API shows them
 * once, and nothing here keeps them.
 */
function listed(created: CreatedTrigger): Trigger {
  const trigger: Partial<CreatedTrigger> = { ...created };
  delete trigger.address;
  delete trigger.signing_secret;
  return trigger as Trigger;
}

/**
 * An answer that may carry an address and a signing secret is gone from the cache as soon as
 * the view that shows them is. Otherwise it would stay for minutes.
 */
const FORGET_AT_ONCE = { gcTime: 0 };

export function useCreateTrigger(workflowId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    ...FORGET_AT_ONCE,
    mutationFn: (trigger: NewTrigger) => triggersApi.create(workflowId, trigger),
    onSuccess: (created) => storeTrigger(queryClient, listed(created)),
  });
}

export function useChangeTrigger(workflowId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...changes }: TriggerChanges & { id: string }) =>
      triggersApi.change(id, changes),
    onSuccess: (saved) => storeTrigger(queryClient, saved),
    // It may have been deleted in another tab.
    onError: () => void queryClient.invalidateQueries({ queryKey: queryKeys.triggers(workflowId) }),
  });
}

/** Gives a webhook a new address and a new signing secret. The answer shows them once. */
export function useRotateTrigger(workflowId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    ...FORGET_AT_ONCE,
    mutationFn: (id: string) => triggersApi.rotate(id),
    onSuccess: (created) => storeTrigger(queryClient, listed(created)),
    onError: () => void queryClient.invalidateQueries({ queryKey: queryKeys.triggers(workflowId) }),
  });
}

export function useDeleteTrigger(workflowId: string) {
  const queryClient = useQueryClient();
  const key = queryKeys.triggers(workflowId);
  return useMutation({
    mutationFn: (id: string) => triggersApi.remove(id),
    onSuccess: (_result, id) => {
      queryClient.setQueryData<TriggerList>(key, (list) =>
        list ? { items: list.items.filter((item) => item.id !== id) } : list,
      );
      void queryClient.invalidateQueries({ queryKey: key });
    },
    // It may have been deleted in another tab.
    onError: () => void queryClient.invalidateQueries({ queryKey: key }),
  });
}
