"use client";

import {
  skipToken,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { ApiError } from "@/lib/api/client";
import { connectionsApi } from "@/lib/api/endpoints";
import type {
  Connection,
  ConnectionDetails,
  ConnectionList,
  SavedConnection,
} from "@/lib/api/types";
import { useMe } from "./hooks";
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

/**
 * The workflows that have a step with a connection. Asked for when somebody is about to delete it,
 * and again every time, because a workflow may have been saved since.
 */
export function useConnectionUses(connectionId: string | null) {
  return useQuery({
    queryKey: queryKeys.connectionUses(connectionId ?? ""),
    queryFn: connectionId === null ? skipToken : () => connectionsApi.uses(connectionId),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}

/** Whether the API refused because the server has no key to encrypt sign-in details with. */
export function isNotSetUp(error: unknown): error is ApiError {
  return error instanceof ApiError && error.code === "connections_not_configured";
}

const NO_KEY = "Connections are not set up on this server.";

/**
 * Why this server cannot store or try out a connection, when it has no key for that, or null. The
 * account says it before anything is typed into a form. A request that needs the key knows better:
 * its refusal counts in its own words, and once one works, the server has its key.
 */
export function useConnectionsNotSetUp(): string | null {
  const ready = useMe().data?.connections_ready;
  const said = useQuery<string | null>({
    queryKey: queryKeys.connectionsNotSetUp,
    queryFn: skipToken,
    staleTime: Infinity,
  });
  if (said.data !== undefined) return said.data;
  return ready === false ? NO_KEY : null;
}

/** Remembers a refusal for lack of a key, until a request that needs the key works. */
function noteRefusal(queryClient: QueryClient, error: unknown) {
  if (isNotSetUp(error)) {
    queryClient.setQueryData<string | null>(queryKeys.connectionsNotSetUp, error.message);
  }
}

function noteKeyWorks(queryClient: QueryClient) {
  queryClient.setQueryData<string | null>(queryKeys.connectionsNotSetUp, null);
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

/**
 * A request with sign-in details, and an answer that may carry a signing secret: both are gone
 * from the cache as soon as the form that sent them is. Otherwise they would stay for minutes.
 */
const FORGET_AT_ONCE = { gcTime: 0 };

export function useCreateConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    ...FORGET_AT_ONCE,
    mutationFn: connectionsApi.create,
    onSuccess: (saved) => {
      noteKeyWorks(queryClient);
      storeConnection(queryClient, listed(saved));
    },
    onError: (error) => noteRefusal(queryClient, error),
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
    ...FORGET_AT_ONCE,
    mutationFn: ({ id, ...changes }: Change) => connectionsApi.change(id, changes),
    onSuccess: (saved, { details }) => {
      // A new name alone is stored without the key.
      if (details) noteKeyWorks(queryClient);
      storeConnection(queryClient, listed(saved));
    },
    onError: (error) => {
      noteRefusal(queryClient, error);
      // It may have been deleted in another tab.
      void queryClient.invalidateQueries({ queryKey: queryKeys.connections });
    },
  });
}

/** Tries a connection out. The answer says whether it works; the list shows it afterwards. */
export function useTestConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => connectionsApi.test(id),
    onSuccess: (result) => {
      noteKeyWorks(queryClient);
      storeConnection(queryClient, result.connection);
    },
    onError: (error) => {
      noteRefusal(queryClient, error);
      // It may have been deleted in another tab.
      void queryClient.invalidateQueries({ queryKey: queryKeys.connections });
    },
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
    // It may have been deleted in another tab.
    onError: () => void queryClient.invalidateQueries({ queryKey: queryKeys.connections }),
  });
}
