import type { ReactNode } from "react";
import { DateTime } from "@/components/common/date-time";
import type { ReportContent } from "@/lib/api/types";
import { formatInteger, formatPercent } from "@/lib/format";
import { limitsInWords } from "@/lib/setups/form";
import { cn } from "@/lib/utils";
import { Heading } from "./report-section";
import { VerificationBadge } from "./verification-badge";

function Fact({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex gap-1.5">
      <dt>{label}</dt>
      <dd className={cn("font-medium text-foreground", className)}>{children}</dd>
    </div>
  );
}

interface ReportHeaderProps {
  report: ReportContent;
  headingLevel: number;
  actions?: ReactNode;
}

/** The title, the question, whether the figures were verified, and the facts of the run. */
export function ReportHeader({ report, headingLevel, actions }: ReportHeaderProps) {
  const overview = report.dataset_overview;
  const setup = report.setup ?? null;
  const limits = setup ? limitsInWords(setup) : "";
  return (
    <header className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1.5">
          <Heading
            level={headingLevel}
            className={cn(
              "font-serif font-semibold wrap-break-word",
              headingLevel === 1 ? "text-[1.75rem] leading-9" : "text-2xl leading-8",
            )}
          >
            {report.title}
          </Heading>
          <p className="max-w-[68ch] text-sm leading-6 wrap-break-word text-muted-foreground">
            <span className="font-medium text-foreground">Question:</span> {report.question}
          </p>
        </div>
        {actions ? (
          <div data-print="hide" className="flex shrink-0 flex-wrap items-center gap-2">
            {actions}
          </div>
        ) : null}
      </div>

      <VerificationBadge verification={report.verification} />

      <dl className="flex flex-wrap gap-x-6 gap-y-1.5 text-sm text-muted-foreground">
        <Fact label="Dataset" className="break-all">
          {overview.name}
        </Fact>
        <Fact label="Size" className="tabular">
          {formatInteger(overview.rows)} rows × {formatInteger(overview.columns)} columns
        </Fact>
        <Fact label="Missing cells" className="tabular">
          {formatPercent(overview.missing_cells_pct, 2)}
        </Fact>
        <Fact label="Generated">
          <DateTime iso={report.generated_at} />
        </Fact>
        <Fact label="Model" className="font-mono text-[13px]">
          {report.model}
        </Fact>
        {setup ? (
          <Fact label="Set-up" className="wrap-break-word">
            {setup.name}
          </Fact>
        ) : null}
      </dl>
      {setup && (setup.instructions || limits) ? (
        <details className="max-w-[68ch] text-sm leading-6 text-muted-foreground">
          <summary className="cursor-pointer rounded-sm underline-offset-4 hover:text-foreground hover:underline">
            What the set-up told the analyst
          </summary>
          <div className="mt-1.5 space-y-1.5 border-l-2 border-border pl-3">
            {setup.instructions ? (
              <p className="wrap-break-word whitespace-pre-line">{setup.instructions}</p>
            ) : null}
            {limits ? <p className="tabular">It was limited to {limits}.</p> : null}
            <p>The figures were computed and checked in the same way as without a set-up.</p>
          </div>
        </details>
      ) : null}
    </header>
  );
}
