"use client";

import { CircleAlert } from "lucide-react";
import { createElement, useCallback, useId, useMemo, useState, type ReactNode } from "react";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { Level, ReportContent } from "@/lib/api/types";
import { DateTime } from "@/components/common/date-time";
import { formatInteger, formatPercent, pluralize } from "@/lib/format";
import { cn } from "@/lib/utils";
import { ChartRenderer } from "./chart-renderer";
import { EvidenceChip, EvidenceChips, EvidenceContext, EvidenceItem } from "./evidence";
import { FigureCheck, isFigureUnverified, VerificationBadge } from "./verification-badge";

const LEVEL_TONE: Record<Level, BadgeTone> = { high: "accent", medium: "neutral", low: "outline" };

/** Prose the model wrote: set in the serif, at a reading measure. */
const PROSE = "max-w-[68ch] font-serif text-base leading-7 wrap-break-word";

type HeadingLevel = 1 | 2 | 3;

function Heading({
  level,
  className,
  children,
  id,
}: {
  level: number;
  className?: string;
  children: ReactNode;
  id?: string;
}) {
  return createElement(`h${Math.min(6, Math.max(1, level))}`, { className, id }, children);
}

function Section({
  title,
  level,
  count,
  children,
  className,
}: {
  title: string;
  level: number;
  count?: number;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={cn("space-y-3", className)}>
      <Heading
        level={level}
        id={id}
        className="flex items-baseline gap-2 font-serif text-xl leading-7 font-semibold"
      >
        {title}
        {count !== undefined ? (
          <span className="tabular font-sans text-sm font-normal text-muted-foreground">
            {count}
          </span>
        ) : null}
      </Heading>
      {children}
    </section>
  );
}

function NoteList({ notes }: { notes: readonly string[] }) {
  return (
    <ul className="list-disc space-y-1.5 pl-5 text-sm leading-6 text-muted-foreground marker:text-input">
      {notes.map((note, index) => (
        <li key={index} className="wrap-break-word">
          {note}
        </li>
      ))}
    </ul>
  );
}

/** Briefly marks the record a cross-reference landed on. Skipped for reduced motion. */
function markLanding(element: HTMLElement) {
  if (typeof element.animate !== "function") return;
  const tint = getComputedStyle(element).getPropertyValue("--accent-soft").trim();
  if (!tint) return;
  element.animate([{ backgroundColor: tint }, { backgroundColor: "transparent" }], {
    duration: 1400,
    easing: "ease-out",
  });
}

export interface ReportViewProps {
  report: ReportContent;
  /** Heading level of the report title; section headings follow from it. */
  headingLevel?: HeadingLevel;
  /** Rendered beside the title: export menu, link to the full report… */
  actions?: ReactNode;
  /** Enables per-table CSV downloads. Omitted for the unauthenticated example. */
  onDownloadTable?: (evidenceId: string) => Promise<unknown>;
  className?: string;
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
  className,
}: ReportViewProps) {
  const domPrefix = useId();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const sectionLevel = headingLevel + 1;
  const itemLevel = headingLevel + 2;

  const evidenceDomId = useCallback((id: string) => `${domPrefix}evidence-${id}`, [domPrefix]);

  const openEvidence = useCallback(
    (id: string) => {
      setExpanded((current) => (current.has(id) ? current : new Set(current).add(id)));
      // Wait for the panel to render before moving to it.
      requestAnimationFrame(() => {
        const element = document.getElementById(evidenceDomId(id));
        if (!element) return;
        const reduceMotion =
          window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
        element.scrollIntoView?.({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
        document.getElementById(`${evidenceDomId(id)}-trigger`)?.focus({ preventScroll: true });
        if (!reduceMotion) markLanding(element);
      });
    },
    [evidenceDomId],
  );

  const toggleEvidence = useCallback((id: string) => {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const context = useMemo(
    () => ({ known: new Set(report.methodology.map((record) => record.id)), open: openEvidence }),
    [report.methodology, openEvidence],
  );

  const overview = report.dataset_overview;
  const allExpanded = report.methodology.length > 0 && expanded.size === report.methodology.length;
  const verificationNotes = report.verification.notes ?? [];

  return (
    <EvidenceContext.Provider value={context}>
      <article className={cn("flex min-w-0 flex-col gap-10", className)}>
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
            <div className="flex gap-1.5">
              <dt>Dataset</dt>
              <dd className="font-medium break-all text-foreground">{overview.name}</dd>
            </div>
            <div className="flex gap-1.5">
              <dt>Size</dt>
              <dd className="tabular font-medium text-foreground">
                {formatInteger(overview.rows)} rows × {formatInteger(overview.columns)} columns
              </dd>
            </div>
            <div className="flex gap-1.5">
              <dt>Missing cells</dt>
              <dd className="tabular font-medium text-foreground">
                {formatPercent(overview.missing_cells_pct, 2)}
              </dd>
            </div>
            <div className="flex gap-1.5">
              <dt>Generated</dt>
              <dd className="font-medium text-foreground">
                <DateTime iso={report.generated_at} />
              </dd>
            </div>
            <div className="flex gap-1.5">
              <dt>Model</dt>
              <dd className="font-mono text-[13px] font-medium text-foreground">{report.model}</dd>
            </div>
          </dl>
        </header>

        <Section title="Summary" level={sectionLevel}>
          <p className={cn(PROSE, "text-[17px] leading-8")}>{report.executive_summary}</p>
        </Section>

        {report.key_metrics.length > 0 ? (
          <Section title="Key metrics" level={sectionLevel}>
            {/* A ledger: label, figure, the tick, and the computation it was checked against. */}
            <ul className="grid max-w-3xl grid-cols-[minmax(0,1fr)_auto_auto] border-y border-border">
              {report.key_metrics.map((metric, index) => (
                <li
                  key={`${metric.label}-${index}`}
                  className="col-span-full grid grid-cols-subgrid items-start gap-x-3 border-b border-border py-2.5 last:border-b-0 sm:gap-x-5"
                >
                  <div className="min-w-0">
                    <p className="text-sm leading-6 wrap-break-word">{metric.label}</p>
                    {metric.context ? (
                      <p className="mt-0.5 text-sm leading-5 text-muted-foreground">
                        {metric.context}
                      </p>
                    ) : null}
                  </div>
                  <p className="tabular text-right text-base leading-6 font-semibold wrap-break-word sm:text-lg">
                    {metric.value}
                  </p>
                  <div className="flex h-6 items-center gap-1.5">
                    <FigureCheck
                      verified={!isFigureUnverified(metric.value, report.verification)}
                    />
                    <EvidenceChips ids={metric.evidence_ids} />
                  </div>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}

        {report.findings.length > 0 ? (
          <Section title="Findings" level={sectionLevel} count={report.findings.length}>
            <ol className="max-w-3xl divide-y divide-border border-y border-border">
              {report.findings.map((finding, index) => (
                <li key={`${finding.title}-${index}`} className="space-y-1.5 py-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <Heading
                      level={itemLevel}
                      className="min-w-0 text-[15px] leading-6 font-semibold wrap-break-word"
                    >
                      {finding.title}
                    </Heading>
                    <Badge tone={LEVEL_TONE[finding.significance]}>
                      {finding.significance} significance
                    </Badge>
                  </div>
                  <p className={PROSE}>{finding.detail}</p>
                  <EvidenceChips ids={finding.evidence_ids} className="pt-1" />
                </li>
              ))}
            </ol>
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
            <ul className="max-w-3xl divide-y divide-border border-y border-border">
              {report.anomalies.map((anomaly, index) => (
                <li key={`${anomaly.title}-${index}`} className="flex gap-2.5 py-4">
                  <CircleAlert
                    className="mt-1 size-4 shrink-0 text-warning-text"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 space-y-1.5">
                    <Heading
                      level={itemLevel}
                      className="text-[15px] leading-6 font-semibold wrap-break-word"
                    >
                      {anomaly.title}
                    </Heading>
                    <p className={PROSE}>{anomaly.detail}</p>
                    <EvidenceChips ids={anomaly.evidence_ids} className="pt-1" />
                  </div>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}

        {report.recommendations.length > 0 ? (
          <Section
            title="Recommendations"
            level={sectionLevel}
            count={report.recommendations.length}
          >
            <ol className="max-w-3xl divide-y divide-border border-y border-border">
              {report.recommendations.map((recommendation, index) => (
                <li key={`${recommendation.action}-${index}`} className="space-y-1.5 py-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <p className="min-w-0 text-[15px] leading-6 font-semibold wrap-break-word">
                      {recommendation.action}
                    </p>
                    <Badge tone={LEVEL_TONE[recommendation.priority]}>
                      {recommendation.priority} priority
                    </Badge>
                  </div>
                  <p className="max-w-[68ch] text-sm leading-6 wrap-break-word text-muted-foreground">
                    {recommendation.rationale}
                  </p>
                </li>
              ))}
            </ol>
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
          <p className="max-w-[68ch] text-sm leading-6 text-muted-foreground">
            Every figure above was computed from the dataset by a deterministic tool. Each record
            below is one of those computations: what was run, with which arguments, and what it
            returned. A figure and the record it came from carry the same reference.
          </p>

          {report.plan.length > 0 ? (
            <div className="space-y-1.5">
              <Heading level={itemLevel} className="text-sm font-semibold">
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
                <Heading level={itemLevel} className="flex items-baseline gap-2 text-sm">
                  <span className="font-semibold">Evidence</span>
                  <span className="tabular font-normal text-muted-foreground">
                    {pluralize(report.methodology.length, "computation")}
                  </span>
                </Heading>
                <Button
                  variant="ghost"
                  size="sm"
                  data-print="hide"
                  onClick={() =>
                    setExpanded(
                      allExpanded
                        ? new Set()
                        : new Set(report.methodology.map((record) => record.id)),
                    )
                  }
                >
                  {allExpanded ? "Collapse all" : "Expand all"}
                </Button>
              </div>
              <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
                {report.methodology.map((record) => (
                  <EvidenceItem
                    key={record.id}
                    record={record}
                    domId={evidenceDomId(record.id)}
                    expanded={expanded.has(record.id)}
                    onToggle={() => toggleEvidence(record.id)}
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
              <Heading level={itemLevel} className="text-sm font-semibold">
                Verification
              </Heading>
              <NoteList notes={verificationNotes} />
            </div>
          ) : null}
        </Section>
      </article>
    </EvidenceContext.Provider>
  );
}
