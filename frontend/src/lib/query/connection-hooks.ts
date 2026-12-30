"use client";

import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { connectionsApi } from "@/lib/api/endpoints";
import type {
  Connection,
  ConnectionDetails,
  ConnectionList,
  SavedConnection,
} from "@/lib/api/types";
import { queryKeys } from "./keys";
import { useWorkflowsEnabled } from "./workflow-hooks";

/** One page: more than an account can have with the limits that this server ships with. */
const ALL = { limit: 100 };

/** The connections of this account, without their secrets. */
export function useConnections() {
  const enabled = useWorkflowsEnabled();
  return useQuery({
    queryKey: queryKeys.connections,
    queryFn: () => connectionsApi.list(ALL),
    enabled,
  });
}

/** Puts a connection that the API returned into the list, in place of its older state. */
function storeConnection(queryClient: QueryClient, connection: Connection) {
  queryClient.setQueryData<ConnectionList>(queryKeys.connections, (list) => {
    if (!list) return list;
    const known = list.items.some((item) => item.id === connection.id);
    const items = known
      ? list.items.map((item) => (item.id === connection.id ? connection : item))
      : [connection, ...list.items];
    return { items, total: known ? list.total : list.total + 1 };
  });
  void queryClient.invalidateQueries({ queryKey: queryKeys.connections });
}

/** Without the signing secret. The answer of the API shows it once, and nothing here keeps it. */
function listed(saved: SavedConnection): Connection {
  const connection: Partial<SavedConnection> = { ...saved };
  delete connection.signing_secret;
  return connection as Connection;
}

export function useCreateConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: connectionsApi.create,
    onSuccess: (saved) => storeConnection(queryClient, listed(saved)),
  });
}

interface Change {
  id: string;
  name?: string;
  details?: ConnectionDetails;
}

export function useChangeConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...changes }: Change) => connectionsApi.change(id, changes),
    onSuccess: (saved) => storeConnection(queryClient, listed(saved)),
  });
}

/** Tries a connection out. The answer says whether it works; the list shows it afterwards. */
export function useTestConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => connectionsApi.test(id),
    onSuccess: (result) => storeConnection(queryClient, result.connection),
    // It may have been deleted in another tab.
    onError: () => void queryClient.invalidateQueries({ queryKey: queryKeys.connections }),
  });
}

export function useDeleteConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => connectionsApi.remove(id),
    onSuccess: (_result, id) => {
      queryClient.setQueryData<ConnectionList>(queryKeys.connections, (list) => {
        const items = list?.items.filter((item) => item.id !== id);
        if (!list || !items || items.length === list.items.length) return list;
        return { items, total: list.total - 1 };
      });
      void queryClient.invalidateQueries({ queryKey: queryKeys.connections });
    },
  });
}
