import type { components } from "./schema";

type Schemas = components["schemas"];

export type User = Schemas["UserOut"];
export type Usage = Schemas["UsageOut"];
export type UsageHistory = Schemas["UsageHistoryOut"];

export type DatasetSummary = Schemas["DatasetSummary"];
export type Dataset = Schemas["DatasetOut"];
export type DatasetList = Schemas["DatasetList"];
export type ColumnProfile = Schemas["ColumnProfile"];
export type DatasetPreview = Schemas["DatasetPreview"];
export type SuggestedQuestions = Schemas["SuggestedQuestions"];
export type UploadTicket = Schemas["UploadTicket"];

export type AnalysisSummary = Schemas["AnalysisSummary"];
export type Analysis = Schemas["AnalysisOut"];
export type AnalysisList = Schemas["AnalysisList"];
export type AnalysisStatus = AnalysisSummary["status"];
export type AnalysisMessage = Schemas["MessageOut"];
export type AnalysisEvent = Schemas["EventOut"];
export type AnalysisEvents = Schemas["EventsOut"];

export type Report = Schemas["ReportOut"];
export type ReportList = Schemas["ReportList"];
export type ReportContent = Schemas["ReportContent"];
export type EvidenceRecord = Schemas["EvidenceRecord"];
export type Verification = Schemas["Verification"];
export type FigureCheck = Schemas["FigureCheck"];
export type CheckResult = FigureCheck["result"];
export type Chart = Schemas["Chart"];
export type ChartSeries = Schemas["ChartSeries"];
export type DataTable = Schemas["Table"];
export type Level = Schemas["Finding"]["significance"];

export type WorkflowSummary = Schemas["WorkflowSummary"];
export type Workflow = Schemas["WorkflowOut"];
export type WorkflowList = Schemas["WorkflowList"];
export type WorkflowDefinition = Schemas["WorkflowDefinition"];
export type WorkflowStep = NonNullable<WorkflowDefinition["steps"]>[number];
export type StepType = WorkflowStep["type"];
/** The step of one type, such as `StepOf<"deliver">`. */
export type StepOf<Type extends StepType> = Extract<WorkflowStep, { type: Type }>;
export type StepNeed = Schemas["Need"];
/** One operation of a transform step. */
export type TransformOperation = NonNullable<Schemas["TransformConfig"]["operations"]>[number];
export type FilterCondition = Schemas["FilterCondition"];
export type GroupMetric = Schemas["GroupMetric"];
export type Problem = Schemas["Problem"];
export type WorkflowProblems = Schemas["ValidationResult"];
export type WorkflowVersion = Schemas["VersionOut"];
export type WorkflowVersionDetail = Schemas["VersionDetail"];
export type WorkflowVersionList = Schemas["VersionList"];
export type ToolForm = Schemas["ToolForm"];
export type ToolField = Schemas["ToolField"];
export type ToolList = Schemas["ToolList"];
export type WorkflowTemplate = Schemas["Template"];
export type TemplateList = Schemas["TemplateList"];

export type RunSummary = Schemas["RunSummary"];
export type Run = Schemas["RunOut"];
export type RunList = Schemas["RunList"];
export type RunStatus = RunSummary["status"];
export type RunEvent = Schemas["RunEventOut"];
export type RunEvents = Schemas["RunEventsOut"];
export type StepRun = Schemas["StepRunOut"];
export type StepProgress = Schemas["StepProgress"];
export type StepStatus = StepProgress["status"];
export type StepOutput = Schemas["StepOutput"];
export type Delivery = Schemas["DeliveryOut"];
export type Approval = Schemas["ApprovalOut"];
export type ApprovalList = Schemas["ApprovalList"];

export type Connection = Schemas["ConnectionOut"];
/** A connection as the API returns it once, right after it was stored. */
export type SavedConnection = Schemas["SavedConnection"];
export type ConnectionList = Schemas["ConnectionList"];
export type ConnectionTest = Schemas["ConnectionTest"];
export type ConnectionUses = Schemas["ConnectionUses"];
/** What a person saved for the analyst to keep to: instructions, the tools it may use, and limits. */
export type AnalystSetup = Schemas["SetupOut"];
export type SetupList = Schemas["SetupList"];
export type SetupRequest = Schemas["SetupRequest"];
export type SetupOptions = Schemas["SetupOptions"];
export type SetupUses = Schemas["SetupUses"];
export type ReportSetup = Schemas["ReportSetup"];
/** One request to the assistant of the builder, with its answer once there is one. */
export type AssistantMessage = Schemas["AssistantMessageOut"];
export type AssistantConversation = Schemas["AssistantConversation"];
export type ConnectionKind = Connection["kind"];
/** The sign-in details of one kind. The API takes them and never returns them. */
export type ConnectionDetails = Schemas["CreateConnectionRequest"]["details"];
export type DetailsOf<Kind extends ConnectionKind> = Extract<ConnectionDetails, { kind: Kind }>;

export type Trigger = Schemas["TriggerOut"];
/** A trigger as the API returns it once: a webhook with its address and its signing secret. */
export type CreatedTrigger = Schemas["TriggerCreated"];
export type TriggerList = Schemas["TriggerList"];
export type TriggerKind = Trigger["kind"];
export type Schedule = Schemas["Schedule"];
export type NewTrigger =
  Schemas["ScheduleTrigger"] | Schemas["WebhookTrigger"] | Schemas["DatasetTrigger"];
export type TriggerChanges = Schemas["ChangeTriggerRequest"];

/** A single cell value as produced by the analysis tools. */
export type Scalar = string | number | boolean | null;

export type ExportFormat = "md" | "pdf" | "xlsx" | "csv";

/** Whether an analysis still has work to do. */
export function isActiveStatus(status: AnalysisStatus | undefined): boolean {
  return status === "queued" || status === "running";
}

/** Whether a run can still change by itself or by an answer. */
export function isActiveRun(status: RunStatus | undefined): boolean {
  return status === "running" || status === "waiting";
}
