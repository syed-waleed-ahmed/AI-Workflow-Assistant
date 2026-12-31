import { apiFetch } from "./client";
import type {
  Analysis,
  AnalysisEvents,
  AnalysisList,
  AnalysisSummary,
  AnalystSetup,
  ApprovalList,
  AssistantConversation,
  AssistantMessage,
  ConnectionDetails,
  ConnectionList,
  ConnectionTest,
  ConnectionUses,
  CreatedTrigger,
  Dataset,
  DatasetList,
  DatasetPreview,
  NewTrigger,
  Report,
  ReportList,
  Run,
  RunEvents,
  RunList,
  RunStatus,
  SavedConnection,
  SetupList,
  SetupOptions,
  SetupRequest,
  SetupUses,
  SuggestedQuestions,
  TemplateList,
  ToolList,
  Trigger,
  TriggerChanges,
  TriggerList,
  UploadTicket,
  Usage,
  UsageHistory,
  User,
  Workflow,
  WorkflowDefinition,
  WorkflowList,
  WorkflowVersionDetail,
  WorkflowVersionList,
} from "./types";

export interface PageParams {
  limit?: number;
  offset?: number;
}

const id = (value: string) => encodeURIComponent(value);

export const authApi = {
  register: (body: { email: string; password: string; name: string }) =>
    apiFetch<User>("/auth/register", { method: "POST", body }),
  login: (body: { email: string; password: string }) =>
    apiFetch<User>("/auth/login", { method: "POST", body }),
  logout: () => apiFetch<void>("/auth/logout", { method: "POST", handleUnauthorized: false }),
  me: () => apiFetch<User>("/auth/me"),
};

export const usersApi = {
  updateProfile: (body: { name: string }) => apiFetch<User>("/users/me", { method: "PATCH", body }),
  changePassword: (body: { current_password: string; new_password: string }) =>
    apiFetch<void>("/users/me/password", { method: "POST", body }),
  usage: () => apiFetch<Usage>("/users/me/usage"),
  usageHistory: (days: number) =>
    apiFetch<UsageHistory>("/users/me/usage/history", { query: { days } }),
  deleteAccount: (body: { password: string }) =>
    apiFetch<void>("/users/me/delete", { method: "POST", body }),
};

export const datasetsApi = {
  list: (params: PageParams = {}) => apiFetch<DatasetList>("/datasets", { query: { ...params } }),
  get: (datasetId: string) => apiFetch<Dataset>(`/datasets/${id(datasetId)}`),
  preview: (datasetId: string, params: PageParams = {}) =>
    apiFetch<DatasetPreview>(`/datasets/${id(datasetId)}/preview`, { query: { ...params } }),
  suggestions: (datasetId: string) =>
    apiFetch<SuggestedQuestions>(`/datasets/${id(datasetId)}/suggestions`),
  rename: (datasetId: string, name: string) =>
    apiFetch<Dataset>(`/datasets/${id(datasetId)}`, { method: "PATCH", body: { name } }),
  remove: (datasetId: string) => apiFetch<void>(`/datasets/${id(datasetId)}`, { method: "DELETE" }),
  uploadTicket: () => apiFetch<UploadTicket>("/datasets/upload-ticket", { method: "POST" }),
};

export const analysesApi = {
  list: (params: PageParams & { dataset_id?: string } = {}) =>
    apiFetch<AnalysisList>("/analyses", { query: { ...params } }),
  get: (analysisId: string) => apiFetch<Analysis>(`/analyses/${id(analysisId)}`),
  /** With a set-up, the analysis takes a copy of it and keeps to that copy in every turn. */
  create: (body: { dataset_id: string; question: string; setup_id?: string | null }) =>
    apiFetch<Analysis>("/analyses", { method: "POST", body }),
  followUp: (analysisId: string, question: string) =>
    apiFetch<Analysis>(`/analyses/${id(analysisId)}/messages`, {
      method: "POST",
      body: { question },
    }),
  events: (analysisId: string, after: number, signal?: AbortSignal) =>
    apiFetch<AnalysisEvents>(`/analyses/${id(analysisId)}/events`, { query: { after }, signal }),
  cancel: (analysisId: string) =>
    apiFetch<AnalysisSummary>(`/analyses/${id(analysisId)}/cancel`, { method: "POST" }),
  remove: (analysisId: string) =>
    apiFetch<void>(`/analyses/${id(analysisId)}`, { method: "DELETE" }),
};

export const reportsApi = {
  list: (params: PageParams = {}) => apiFetch<ReportList>("/reports", { query: { ...params } }),
  get: (reportId: string) => apiFetch<Report>(`/reports/${id(reportId)}`),
  remove: (reportId: string) => apiFetch<void>(`/reports/${id(reportId)}`, { method: "DELETE" }),
};

export interface WorkflowChanges {
  /** The revision the changes are based on. The API refuses them when there is a newer one. */
  revision: number;
  name?: string;
  description?: string;
  definition?: WorkflowDefinition;
}

export const workflowsApi = {
  list: (params: PageParams = {}) => apiFetch<WorkflowList>("/workflows", { query: { ...params } }),
  get: (workflowId: string) => apiFetch<Workflow>(`/workflows/${id(workflowId)}`),
  create: (body: { name: string; description?: string; definition?: WorkflowDefinition }) =>
    apiFetch<Workflow>("/workflows", { method: "POST", body }),
  save: (workflowId: string, body: WorkflowChanges) =>
    apiFetch<Workflow>(`/workflows/${id(workflowId)}`, { method: "PATCH", body }),
  remove: (workflowId: string) =>
    apiFetch<void>(`/workflows/${id(workflowId)}`, { method: "DELETE" }),
  publish: (workflowId: string, revision: number) =>
    apiFetch<Workflow>(`/workflows/${id(workflowId)}/publish`, {
      method: "POST",
      body: { revision },
    }),
  versions: (workflowId: string) =>
    apiFetch<WorkflowVersionList>(`/workflows/${id(workflowId)}/versions`),
  version: (workflowId: string, number: number) =>
    apiFetch<WorkflowVersionDetail>(`/workflows/${id(workflowId)}/versions/${number}`),
  tools: () => apiFetch<ToolList>("/workflows/tools"),
  templates: () => apiFetch<TemplateList>("/workflows/templates"),
  run: (workflowId: string) =>
    apiFetch<Run>(`/workflows/${id(workflowId)}/runs`, { method: "POST" }),
  /** With `until`, only that step and the steps before it run. */
  test: (workflowId: string, body: { revision: number; until?: string }) =>
    apiFetch<Run>(`/workflows/${id(workflowId)}/test`, { method: "POST", body }),
};

export interface RunParams extends PageParams {
  workflow_id?: string;
  status?: RunStatus;
}

export const runsApi = {
  list: (params: RunParams = {}) => apiFetch<RunList>("/runs", { query: { ...params } }),
  get: (runId: string) => apiFetch<Run>(`/runs/${id(runId)}`),
  events: (runId: string, after: number, signal?: AbortSignal) =>
    apiFetch<RunEvents>(`/runs/${id(runId)}/events`, { query: { after }, signal }),
  cancel: (runId: string) => apiFetch<Run>(`/runs/${id(runId)}/cancel`, { method: "POST" }),
  retry: (runId: string, sendAgain: boolean) =>
    apiFetch<Run>(`/runs/${id(runId)}/retry`, { method: "POST", body: { send_again: sendAgain } }),
  confirmDelivery: (runId: string, stepRunId: string) =>
    apiFetch<Run>(`/runs/${id(runId)}/steps/${id(stepRunId)}/confirm-delivery`, { method: "POST" }),
  remove: (runId: string) => apiFetch<void>(`/runs/${id(runId)}`, { method: "DELETE" }),
};

export const approvalsApi = {
  list: (params: PageParams = {}) => apiFetch<ApprovalList>("/approvals", { query: { ...params } }),
  decide: (approvalId: string, body: { decision: "approve" | "reject"; comment?: string }) =>
    apiFetch<Run>(`/approvals/${id(approvalId)}`, { method: "POST", body }),
};

export const connectionsApi = {
  list: (params: PageParams = {}) =>
    apiFetch<ConnectionList>("/connections", { query: { ...params } }),
  create: (body: { name: string; details: ConnectionDetails }) =>
    apiFetch<SavedConnection>("/connections", { method: "POST", body }),
  /** New details replace the old ones as a whole, so they need every secret again. */
  change: (connectionId: string, body: { name?: string; details?: ConnectionDetails }) =>
    apiFetch<SavedConnection>(`/connections/${id(connectionId)}`, { method: "PATCH", body }),
  /** Tries the connection out. Nobody gets a message from it. */
  test: (connectionId: string) =>
    apiFetch<ConnectionTest>(`/connections/${id(connectionId)}/test`, { method: "POST" }),
  /** The workflows that have a step with this connection, in their draft or in what runs use. */
  uses: (connectionId: string) => apiFetch<ConnectionUses>(`/connections/${id(connectionId)}/uses`),
  remove: (connectionId: string) =>
    apiFetch<void>(`/connections/${id(connectionId)}`, { method: "DELETE" }),
};

export const setupsApi = {
  /** All of them, by name: an account has few. */
  list: () => apiFetch<SetupList>("/setups"),
  /** The tools and the limits of this server, for the form. */
  options: () => apiFetch<SetupOptions>("/setups/options"),
  create: (body: SetupRequest) => apiFetch<AnalystSetup>("/setups", { method: "POST", body }),
  /** Replaces it as a whole. Analyses that were started with it keep their copy. */
  change: (setupId: string, body: SetupRequest) =>
    apiFetch<AnalystSetup>(`/setups/${id(setupId)}`, { method: "PUT", body }),
  /** The workflows with a step that names it. */
  uses: (setupId: string) => apiFetch<SetupUses>(`/setups/${id(setupId)}/uses`),
  remove: (setupId: string) => apiFetch<void>(`/setups/${id(setupId)}`, { method: "DELETE" }),
};

export const assistantApi = {
  /** What was asked about a workflow and what was answered, the oldest first. */
  conversation: (workflowId: string) =>
    apiFetch<AssistantConversation>(`/workflows/${id(workflowId)}/assistant`),
  /** Asks about the draft as the page has it, saved or not. The answer comes later. */
  ask: (workflowId: string, body: { request: string; definition: WorkflowDefinition }) =>
    apiFetch<AssistantMessage>(`/workflows/${id(workflowId)}/assistant`, { method: "POST", body }),
  /** Keeps what the person did with a proposal. The steps themselves are saved with the draft. */
  decide: (workflowId: string, messageId: string, decision: "accepted" | "rejected") =>
    apiFetch<AssistantMessage>(`/workflows/${id(workflowId)}/assistant/${id(messageId)}`, {
      method: "PATCH",
      body: { decision },
    }),
  /** Takes one request out. One that is still being answered is stopped by it. */
  remove: (workflowId: string, messageId: string) =>
    apiFetch<void>(`/workflows/${id(workflowId)}/assistant/${id(messageId)}`, {
      method: "DELETE",
    }),
  /** Forgets the conversation. A request that is still being answered stays. */
  clear: (workflowId: string) =>
    apiFetch<void>(`/workflows/${id(workflowId)}/assistant`, { method: "DELETE" }),
};

export const triggersApi = {
  list: (workflowId: string) => apiFetch<TriggerList>(`/workflows/${id(workflowId)}/triggers`),
  /** For a webhook the answer carries its address and its signing secret. No later answer does. */
  create: (workflowId: string, body: NewTrigger) =>
    apiFetch<CreatedTrigger>(`/workflows/${id(workflowId)}/triggers`, { method: "POST", body }),
  change: (triggerId: string, body: TriggerChanges) =>
    apiFetch<Trigger>(`/triggers/${id(triggerId)}`, { method: "PATCH", body }),
  remove: (triggerId: string) => apiFetch<void>(`/triggers/${id(triggerId)}`, { method: "DELETE" }),
  /** A new address and a new signing secret for a webhook. The old ones stop working at once. */
  rotate: (triggerId: string) =>
    apiFetch<CreatedTrigger>(`/triggers/${id(triggerId)}/rotate`, { method: "POST" }),
};
