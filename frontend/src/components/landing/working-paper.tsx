import { Check } from "lucide-react";
import { RefMark } from "@/components/reports/ref-mark";
import { FigureMark, verificationSummary } from "@/components/reports/verification-badge";
import sampleReportJson from "@/data/sample-report.json";
import type { ReportContent } from "@/lib/api/types";
import { formatInteger, formatNumber } from "@/lib/format";

// Written by the model from computations on data/sample_sales.csv (src/data/sample-report.json).
const sampleReport = sampleReportJson as unknown as ReportContent;

/**
 * The product's central idea as a working paper: figures from a real report, each ticked and
 * cross-referenced to the computation it came from, and that computation's table with the
 * same reference and a tick on every value a figure agrees with.
 */
export function WorkingPaper() {
  const reference = sampleReport.key_metrics[0]?.evidence_ids[0];
  const evidence = sampleReport.methodology.find((record) => record.id === reference);
  const table = evidence?.table;
  if (!evidence || !table) return null;

  const metrics = sampleReport.key_metrics.filter(
    (metric) => metric.check === "checked" && metric.evidence_ids.includes(evidence.id),
  );
  const stated = new Set(metrics.map((metric) => metric.value));
  const cellText = (value: unknown) =>
    typeof value === "number" ? formatNumber(value) : String(value ?? "");
  // The column the figures were taken from: the one whose values the report states.
  const valueColumn = table.columns.findIndex((_, index) =>
    table.rows.some((row) => typeof row[index] === "number" && stated.has(cellText(row[index]))),
  );
  if (valueColumn < 0) return null;
  const overview = sampleReport.dataset_overview;
  const unchecked = (sampleReport.verification.figures ?? []).filter(
    (figure) => figure.result === "not_checked",
  ).length;

  return (
    <figure className="min-w-0 lg:mt-2">
      <div className="overflow-hidden rounded-lg border border-border bg-card">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-b border-border bg-surface px-4 py-3 sm:px-5">
          <p className="min-w-0 text-sm font-semibold">{sampleReport.title}</p>
          <p className="tabular text-sm text-muted-foreground">
            {overview.name}, {formatInteger(overview.rows)} rows
          </p>
        </div>

        <ul
          aria-label="Figures from the report"
          className="grid grid-cols-[minmax(0,1fr)_auto_auto] px-4 sm:px-5"
        >
          {metrics.map((metric) => (
            <li
              key={metric.label}
              className="col-span-full grid grid-cols-subgrid items-start gap-x-3 border-b border-border py-2.5 last:border-b-0 sm:gap-x-4"
            >
              <span className="text-sm leading-5 text-muted-foreground">{metric.label}</span>
              <span className="tabular text-right text-[15px] leading-5 font-semibold">
                {metric.value}
              </span>
              <span className="flex h-5 items-center gap-1.5">
                <FigureMark result="checked" />
                <RefMark id={evidence.id} />
              </span>
            </li>
          ))}
        </ul>

        <div className="border-t border-border bg-surface px-4 py-4 sm:px-5">
          <p className="flex items-center gap-2.5 text-sm leading-5">
            <RefMark id={evidence.id} />
            <span className="min-w-0 flex-1 font-medium">{evidence.label}</span>
            <code className="hidden font-mono text-xs text-muted-foreground sm:inline">
              {evidence.tool}
            </code>
          </p>
          <table className="mt-3 w-full text-sm">
            <caption className="sr-only">
              Part of the table {evidence.id} returned, with the values the figures agree with
              ticked
            </caption>
            <thead>
              <tr className="text-left text-muted-foreground">
                <th scope="col" className="pb-1.5 font-medium">
                  {table.columns[0]}
                </th>
                <th scope="col" className="pb-1.5 text-right font-medium">
                  {table.columns[valueColumn]}
                </th>
                <th scope="col" className="w-7 pb-1.5">
                  <span className="sr-only">Agrees with a figure</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, index) => {
                const value = cellText(row[valueColumn]);
                return (
                  <tr key={index} className="border-t border-border">
                    <td className="py-1.5 pr-3">{cellText(row[0])}</td>
                    <td className="tabular py-1.5 text-right">{value}</td>
                    <td className="py-1.5 pl-2">
                      {stated.has(value) ? <FigureMark result="checked" className="flex" /> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <p className="flex items-start gap-2 border-t border-border px-4 py-2.5 text-sm leading-5 font-medium text-success-text sm:px-5">
          <Check className="mt-0.5 size-4 shrink-0" strokeWidth={3} aria-hidden="true" />
          {verificationSummary(sampleReport.verification)}
          {unchecked > 0 ? `, ${unchecked} not checked` : null}
        </p>
      </div>
      <figcaption className="mt-3 text-sm leading-6 text-muted-foreground">
        Figures from a real report on the sample dataset, each ticked against the computation they
        came from ({evidence.id}).
      </figcaption>
    </figure>
  );
}
