import type { ReportContent } from "@/lib/api/types";
import { EvidenceChips } from "./evidence-chips";
import { FigureMark } from "./verification-badge";

/**
 * A ledger: label, figure, the result of its check, and the computation it came from. Reports
 * from before version 1.3 have no result per figure, so theirs carry no mark.
 */
export function KeyMetrics({ report }: { report: ReportContent }) {
  return (
    <ul className="grid max-w-3xl grid-cols-[minmax(0,1fr)_auto_auto] border-y border-border">
      {report.key_metrics.map((metric, index) => (
        <li
          key={`${metric.label}-${index}`}
          className="col-span-full grid grid-cols-subgrid items-start gap-x-3 border-b border-border py-2.5 last:border-b-0 sm:gap-x-5"
        >
          <div className="min-w-0">
            <p className="text-sm leading-6 wrap-break-word">{metric.label}</p>
            {metric.context ? (
              <p className="mt-0.5 text-sm leading-5 text-muted-foreground">{metric.context}</p>
            ) : null}
          </div>
          <p className="tabular text-right text-base leading-6 font-semibold wrap-break-word sm:text-lg">
            {metric.value}
          </p>
          <div className="flex h-6 items-center gap-1.5">
            {metric.check ? <FigureMark result={metric.check} /> : null}
            <EvidenceChips ids={metric.evidence_ids} />
          </div>
        </li>
      ))}
    </ul>
  );
}
