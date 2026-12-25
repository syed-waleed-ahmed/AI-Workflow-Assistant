import { CircleAlert } from "lucide-react";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import type { Level, ReportContent } from "@/lib/api/types";
import { EvidenceChips } from "./evidence-chips";
import { Heading, PROSE } from "./report-section";

const LEVEL_TONE: Record<Level, BadgeTone> = { high: "accent", medium: "neutral", low: "outline" };

export function Findings({
  findings,
  headingLevel,
}: {
  findings: ReportContent["findings"];
  headingLevel: number;
}) {
  return (
    <ol className="max-w-3xl divide-y divide-border border-y border-border">
      {findings.map((finding, index) => (
        <li key={`${finding.title}-${index}`} className="space-y-1.5 py-4">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <Heading
              level={headingLevel}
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
  );
}

export function Anomalies({
  anomalies,
  headingLevel,
}: {
  anomalies: ReportContent["anomalies"];
  headingLevel: number;
}) {
  return (
    <ul className="max-w-3xl divide-y divide-border border-y border-border">
      {anomalies.map((anomaly, index) => (
        <li key={`${anomaly.title}-${index}`} className="flex gap-2.5 py-4">
          <CircleAlert className="mt-1 size-4 shrink-0 text-warning-text" aria-hidden="true" />
          <div className="min-w-0 space-y-1.5">
            <Heading
              level={headingLevel}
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
  );
}

export function Recommendations({
  recommendations,
}: {
  recommendations: ReportContent["recommendations"];
}) {
  return (
    <ol className="max-w-3xl divide-y divide-border border-y border-border">
      {recommendations.map((recommendation, index) => (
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
  );
}
