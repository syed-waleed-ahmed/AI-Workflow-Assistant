"use client";

import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { assistantApi } from "@/lib/api/endpoints";
import type { AssistantConversation, AssistantMessage, WorkflowDefinition } from "@/lib/api/types";
import { useMe } from "./hooks";
import { queryKeys } from "./keys";

const ANSWER_POLL_MS = 2000;

/** Whether a request has no answer yet: it waits for its turn, or the model is asked. */
export const isWaiting = (message: AssistantMessage) =>
  message.status === "queued" || message.status === "running";

/** Whether the builder of this server has an assistant. False until it is known. */
export function useAssistantEnabled(): boolean {
  return useMe().data?.assistant_enabled ?? false;
}

/**
 * The conversation about a workflow. Read only while its panel is open, and again every two
 * seconds while a request waits for its answer.
 */
export function useAssistantConversation(workflowId: string, open: boolean) {
  return useQuery({
    queryKey: queryKeys.assistant(workflowId),
    queryFn: open ? () => assistantApi.conversation(workflowId) : skipToken,
    refetchInterval: (query) => (query.state.data?.items.some(isWaiting) ? ANSWER_POLL_MS : false),
  });
}

function useConversationCache(workflowId: string) {
  const queryClient = useQueryClient();
  const queryKey = queryKeys.assistant(workflowId);
  return {
    change: (update: (talk: AssistantConversation) => AssistantConversation) =>
      queryClient.setQueryData<AssistantConversation>(queryKey, (talk) =>
        talk ? update(talk) : talk,
      ),
    readAgain: () => void queryClient.invalidateQueries({ queryKey }),
  };
}

/** Asks the assistant about the draft as the page has it. */
export function useAskAssistant(workflowId: string) {
  const cache = useConversationCache(workflowId);
  return useMutation({
    mutationFn: (body: { request: string; definition: WorkflowDefinition }) =>
      assistantApi.ask(workflowId, body),
    onSuccess: (message) =>
      cache.change((talk) => ({
        ...talk,
        items: [...talk.items, message],
        requests_today: talk.requests_today + 1,
      })),
    // A refusal means a limit, or a request that is still waiting. The conversation says which.
    onError: cache.readAgain,
  });
}

/** Keeps what the person did with a proposal. */
export function useDecideOnProposal(workflowId: string) {
  const cache = useConversationCache(workflowId);
  return useMutation({
    mutationFn: (input: { messageId: string; decision: "accepted" | "rejected" }) =>
      assistantApi.decide(workflowId, input.messageId, input.decision),
    onSuccess: (message) =>
      cache.change((talk) => ({
        ...talk,
        items: talk.items.map((item) => (item.id === message.id ? message : item)),
      })),
  });
}

/** Takes one request out of the conversation, which stops it when it is still being answered. */
export function useRemoveAssistantMessage(workflowId: string) {
  const cache = useConversationCache(workflowId);
  return useMutation({
    mutationFn: (messageId: string) => assistantApi.remove(workflowId, messageId),
    onSuccess: (_nothing, messageId) =>
      cache.change((talk) => ({
        ...talk,
        items: talk.items.filter((item) => item.id !== messageId),
      })),
    onError: cache.readAgain,
  });
}

export function useClearAssistant(workflowId: string) {
  const cache = useConversationCache(workflowId);
  return useMutation({
    mutationFn: () => assistantApi.clear(workflowId),
    onSuccess: () => cache.change((talk) => ({ ...talk, items: talk.items.filter(isWaiting) })),
  });
}
