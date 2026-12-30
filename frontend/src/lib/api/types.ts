import type { components } from "./schema";

type Schemas = components["schemas"];

export type User = Schemas["UserOut"];
export type Usage = Schemas["UsageOut"];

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
export type Problem = Schemas["Problem"];
export type WorkflowProblems = Schemas["ValidationResult"];
export type WorkflowVersion = Schemas["VersionOut"];
export type WorkflowVersionDetail = Schemas["VersionDetail"];
export type WorkflowVersionList = Schemas["VersionList"];
export type ToolForm = Schemas["ToolForm"];
export type ToolField = Schemas["ToolField"];
export type ToolList = Schemas["ToolList"];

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
