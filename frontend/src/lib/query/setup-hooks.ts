"use client";

import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { setupsApi } from "@/lib/api/endpoints";
import type { AnalystSetup, SetupList, SetupRequest } from "@/lib/api/types";
import { queryKeys } from "./keys";

/** The set-ups of this account, by name. */
export function useSetups() {
  return useQuery({ queryKey: queryKeys.setups, queryFn: setupsApi.list });
}

/** What a form for a set-up may offer. It only changes when the server is set up differently. */
export function useSetupOptions() {
  return useQuery({
    queryKey: queryKeys.setupOptions,
    queryFn: setupsApi.options,
    staleTime: 60 * 60 * 1000,
  });
}

/**
 * The workflows with a step that names a set-up. Asked for when somebody is about to delete it,
 * and again every time, because a workflow may have been saved since.
 */
export function useSetupUses(setupId: string | null) {
  return useQuery({
    queryKey: queryKeys.setupUses(setupId ?? ""),
    queryFn: setupId === null ? skipToken : () => setupsApi.uses(setupId),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

const byName = (a: AnalystSetup, b: AnalystSetup) =>
  a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** Creates a set-up, or replaces the one with this id, and puts the answer into the list. */
export function useSaveSetup(setupId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SetupRequest) =>
      setupId === null ? setupsApi.create(body) : setupsApi.change(setupId, body),
    onSuccess: (saved) => {
      queryClient.setQueryData<SetupList>(queryKeys.setups, (list) => {
        if (!list) return list;
        const items = [...list.items.filter((item) => item.id !== saved.id), saved].sort(byName);
        return { items, total: items.length };
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.setups });
    },
  });
}

export function useDeleteSetup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: setupsApi.remove,
    onSuccess: (_nothing, setupId) => {
      queryClient.setQueryData<SetupList>(queryKeys.setups, (list) => {
        if (!list) return list;
        const items = list.items.filter((item) => item.id !== setupId);
        return { items, total: items.length };
      });
      // A workflow that names it has a problem to show from now on.
      void queryClient.invalidateQueries({ queryKey: ["workflows"] });
    },
  });
}
