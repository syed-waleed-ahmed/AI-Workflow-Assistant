import { Button } from "@/components/ui/button";
import type { ReportContent } from "@/lib/api/types";
import { pluralize } from "@/lib/format";
import { EvidenceItem } from "./evidence-item";
import { Heading, NoteList } from "./report-section";
import type { EvidenceRecords } from "./use-evidence-records";

interface MethodologyProps {
  report: ReportContent;
  records: EvidenceRecords;
  headingLevel: number;
  onDownloadTable?: (evidenceId: string) => Promise<unknown>;
}

/** How the report was made: the plan, every computation, and what verification noted. */
export function Methodology({ report, records, headingLevel, onDownloadTable }: MethodologyProps) {
  const verificationNotes = report.verification.notes ?? [];
  return (
    <>
      <p className="max-w-[68ch] text-sm leading-6 text-muted-foreground">
        Every figure above was computed from the dataset by a deterministic tool. Each record below
        is one of those computations: what was run, with which arguments, and what it returned. A
        figure and the record it came from carry the same reference.
      </p>

      {report.plan.length > 0 ? (
        <div className="space-y-1.5">
          <Heading level={headingLevel} className="text-sm font-semibold">
            Analysis plan
          </Heading>
          <ol className="max-w-[68ch] list-decimal space-y-1 pl-5 text-sm leading-6 text-muted-foreground marker:tabular-nums">
            {report.plan.map((step, index) => (
              <li key={index} className="wrap-break-word">
                {step}
              </li>
            ))}
          </ol>
        </div>
      ) : null}

      {report.methodology.length > 0 ? (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <Heading level={headingLevel} className="flex items-baseline gap-2 text-sm">
              <span className="font-semibold">Evidence</span>
              <span className="tabular font-normal text-muted-foreground">
                {pluralize(report.methodology.length, "computation")}
              </span>
            </Heading>
            <Button variant="ghost" size="sm" data-print="hide" onClick={records.toggleAll}>
              {records.allExpanded ? "Collapse all" : "Expand all"}
            </Button>
          </div>
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
            {report.methodology.map((record) => (
              <EvidenceItem
                key={record.id}
                record={record}
                domId={records.domId(record.id)}
                expanded={records.expanded.has(record.id)}
                onToggle={() => records.toggle(record.id)}
                onDownloadTable={onDownloadTable}
              />
            ))}
          </ul>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          No computations were recorded for this report.
        </p>
      )}

      {verificationNotes.length > 0 ? (
        <div className="space-y-1.5">
          <Heading level={headingLevel} className="text-sm font-semibold">
            Verification
          </Heading>
          <NoteList notes={verificationNotes} />
        </div>
      ) : null}
    </>
  );
}
