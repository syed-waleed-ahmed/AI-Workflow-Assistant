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

/** A single cell value as produced by the analysis tools. */
export type Scalar = string | number | boolean | null;

export type ExportFormat = "md" | "pdf" | "xlsx" | "csv";

/** Whether an analysis still has work to do. */
export function isActiveStatus(status: AnalysisStatus | undefined): boolean {
  return status === "queued" || status === "running";
}
