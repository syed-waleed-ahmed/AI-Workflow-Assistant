import type { ReportContent } from "@/lib/api/types";
import { EvidenceChips } from "./evidence-chips";
import { FigureCheck, isFigureUnverified } from "./verification-badge";

/** A ledger: label, figure, the tick, and the computation the figure was checked against. */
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
            <FigureCheck verified={!isFigureUnverified(metric.value, report.verification)} />
            <EvidenceChips ids={metric.evidence_ids} />
          </div>
        </li>
      ))}
    </ul>
  );
}
