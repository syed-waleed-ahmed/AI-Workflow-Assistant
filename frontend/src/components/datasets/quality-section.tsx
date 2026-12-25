import { CircleCheck, Info } from "lucide-react";
import type { Dataset } from "@/lib/api/types";
import { formatInteger, formatPercent } from "@/lib/format";
import { QualityBadge, SeverityBadge } from "./badges";
import { Fact } from "./dataset-facts";

/** What is wrong with the data, and what was changed when the file was read. */
export function QualitySection({ dataset }: { dataset: Dataset }) {
  const {
    quality,
    ingest_notes: ingestNotes = [],
    duplicate_rows: duplicateRows,
  } = dataset.profile;
  return (
    <section aria-labelledby="dataset-quality" className="min-w-0 space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 id="dataset-quality" className="text-base leading-6 font-semibold">
          Data quality
        </h2>
        <QualityBadge score={quality.score} />
      </div>
      <div className="space-y-4">
        <dl className="grid grid-cols-2 gap-4 border-y border-border py-3">
          <Fact
            label="Missing cells"
            value={`${formatPercent(quality.missing_cells_pct, 2)} (${formatInteger(quality.missing_cells)})`}
          />
          <Fact label="Duplicate rows" value={formatInteger(duplicateRows)} />
        </dl>
        {quality.issues.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <CircleCheck className="size-4 text-success-text" aria-hidden="true" />
            No quality issues were detected.
          </p>
        ) : (
          <ul className="space-y-2" aria-label="Quality issues">
            {quality.issues.map((issue, index) => (
              <li key={index} className="flex items-start gap-2 text-sm leading-5">
                <SeverityBadge severity={issue.severity} />
                <span className="min-w-0 wrap-break-word">
                  {issue.column ? <span className="font-medium">{issue.column}: </span> : null}
                  <span className="text-muted-foreground">{issue.message}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        {ingestNotes.length > 0 ? (
          <div className="space-y-1.5">
            <p className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground">
              <Info className="size-4" aria-hidden="true" />
              Import notes
            </p>
            <ul className="list-disc space-y-1 pl-5 text-sm leading-6 text-muted-foreground marker:text-input">
              {ingestNotes.map((note, index) => (
                <li key={index} className="wrap-break-word">
                  {note}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}
