"use client";

import { useMemo, type ReactNode } from "react";
import { ChartRenderer } from "@/components/charts/chart-renderer";
import type { ReportContent } from "@/lib/api/types";
import { cn } from "@/lib/utils";
import { EvidenceChip, EvidenceContext } from "./evidence-chips";
import { KeyMetrics } from "./key-metrics";
import { Methodology } from "./methodology";
import { ReportHeader } from "./report-header";
import { Anomalies, Findings, Recommendations } from "./report-lists";
import { NoteList, PROSE, Section } from "./report-section";
import { useEvidenceRecords } from "./use-evidence-records";

interface ReportViewProps {
  report: ReportContent;
  /** Heading level of the report title; section headings follow from it. */
  headingLevel?: 1 | 2;
  /** Rendered beside the title: export menu, link to the full report… */
  actions?: ReactNode;
  /** Enables per-table CSV downloads. Omitted when the report is not stored on the API. */
  onDownloadTable?: (evidenceId: string) => Promise<unknown>;
}

/**
 * Renders a structured report. Every metric and finding carries a cross-reference mark for
 * each evidence record it cites; activating one opens that record in the Methodology section,
 * which carries the same mark.
 */
export function ReportView({
  report,
  headingLevel = 2,
  actions,
  onDownloadTable,
}: ReportViewProps) {
  const evidenceIds = useMemo(
    () => report.methodology.map((record) => record.id),
    [report.methodology],
  );
  const records = useEvidenceRecords(evidenceIds);
  const evidence = useMemo(
    () => ({ known: new Set(evidenceIds), open: records.open }),
    [evidenceIds, records.open],
  );
  const sectionLevel = headingLevel + 1;
  const itemLevel = headingLevel + 2;

  return (
    <EvidenceContext.Provider value={evidence}>
      <article className="flex min-w-0 flex-col gap-10">
        <ReportHeader report={report} headingLevel={headingLevel} actions={actions} />

        <Section title="Summary" level={sectionLevel}>
          <p className={cn(PROSE, "text-[17px] leading-8")}>{report.executive_summary}</p>
        </Section>

        {report.key_metrics.length > 0 ? (
          <Section title="Key metrics" level={sectionLevel}>
            <KeyMetrics report={report} />
          </Section>
        ) : null}

        {report.findings.length > 0 ? (
          <Section title="Findings" level={sectionLevel} count={report.findings.length}>
            <Findings findings={report.findings} headingLevel={itemLevel} />
          </Section>
        ) : null}

        {report.visualizations.length > 0 ? (
          <Section title="Charts" level={sectionLevel}>
            <div className="grid items-start gap-4 xl:grid-cols-2">
              {report.visualizations.map((visualization, index) => (
                <ChartRenderer
                  key={`${visualization.evidence_id}-${index}`}
                  chart={visualization.chart}
                  source={<EvidenceChip id={visualization.evidence_id} className="mt-0.5" />}
                />
              ))}
            </div>
          </Section>
        ) : null}

        {report.anomalies.length > 0 ? (
          <Section title="Anomalies" level={sectionLevel} count={report.anomalies.length}>
            <Anomalies anomalies={report.anomalies} headingLevel={itemLevel} />
          </Section>
        ) : null}

        {report.recommendations.length > 0 ? (
          <Section
            title="Recommendations"
            level={sectionLevel}
            count={report.recommendations.length}
          >
            <Recommendations recommendations={report.recommendations} />
          </Section>
        ) : null}

        {report.data_quality.length > 0 || report.limitations.length > 0 ? (
          <div className="grid max-w-5xl gap-8 md:grid-cols-2">
            {report.data_quality.length > 0 ? (
              <Section title="Data quality" level={sectionLevel}>
                <NoteList notes={report.data_quality} />
              </Section>
            ) : null}
            {report.limitations.length > 0 ? (
              <Section title="Limitations" level={sectionLevel}>
                <NoteList notes={report.limitations} />
              </Section>
            ) : null}
          </div>
        ) : null}

        <Section title="Methodology" level={sectionLevel} className="space-y-5">
          <Methodology
            report={report}
            records={records}
            headingLevel={itemLevel}
            onDownloadTable={onDownloadTable}
          />
        </Section>
      </article>
    </EvidenceContext.Provider>
  );
}
