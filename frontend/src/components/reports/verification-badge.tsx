import { Check, CircleAlert, CircleDashed } from "lucide-react";
import type { CheckResult, FigureCheck as Figure, Verification } from "@/lib/api/types";
import { pluralize } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * What the comparison of the figures with the computed results found. Reports written before
 * version 1.3 have no result per figure: their check only looked for equal numbers.
 */
export function verificationSummary(verification: Verification): string {
  const compared = verification.numbers_checked;
  const figures = verification.figures ?? [];
  if (figures.length === 0) {
    const unmatched = verification.unverified_numbers?.length ?? 0;
    if (compared === 0) return "No figure needed checking";
    return unmatched > 0
      ? `${unmatched} of ${pluralize(compared, "figure")} matched no computed value`
      : `${pluralize(compared, "figure")} compared with the computed values`;
  }
  const wrong = figures.filter((figure) => figure.result === "mismatch").length;
  if (compared === 0) return "No figure could be compared with the computed results";
  if (wrong > 0) {
    return `${wrong} of ${pluralize(compared, "figure")} ${wrong === 1 ? "does" : "do"} not agree with the computed results`;
  }
  return compared === 1
    ? "1 figure agrees with the computed results"
    : `${compared} figures agree with the computed results`;
}

const PLACES: Record<string, string> = {
  title: "title",
  executive_summary: "summary",
  key_metrics: "key metric",
  findings: "finding",
  anomalies: "anomaly",
  data_quality: "data quality note",
};

/** "finding 1" for `findings[0].detail`. */
export function placeName(place: string): string {
  const [, section = "", index] = /^(\w+)(?:\[(\d+)\])?/.exec(place) ?? [];
  const name = PLACES[section] ?? section;
  return index === undefined ? name : `${name} ${Number(index) + 1}`;
}

const MARKS = {
  checked: {
    icon: Check,
    label: "Agrees with the computed result",
    colour: "text-success-text",
    stroke: 3,
  },
  mismatch: {
    icon: CircleAlert,
    label: "Does not agree with the computed result",
    colour: "text-warning-text",
    stroke: 2,
  },
  not_checked: {
    icon: CircleDashed,
    label: "Not checked",
    colour: "text-muted-foreground",
    stroke: 2,
  },
} as const;

/** The tick an auditor puts beside a figure, or the mark for one that was not confirmed. */
export function FigureMark({ result, className }: { result: CheckResult; className?: string }) {
  const { icon: Icon, label, colour, stroke } = MARKS[result];
  return (
    <span className={cn("inline-flex shrink-0", colour, className)} title={label}>
      <Icon className="size-4" strokeWidth={stroke} aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </span>
  );
}

function FigureList({ figures }: { figures: Figure[] }) {
  return (
    <ul className="mt-1.5 space-y-1">
      {figures.map((figure, index) => (
        <li key={index} className="wrap-break-word">
          <span className="tabular font-semibold">{figure.text}</span> in {placeName(figure.place)}
          {figure.reason ? `: ${figure.reason}` : null}
        </li>
      ))}
    </ul>
  );
}

/** What was compared, every figure that does not agree, and on request those left unchecked. */
export function VerificationBadge({ verification }: { verification: Verification }) {
  const agrees = verification.status === "verified";
  const figures = verification.figures ?? [];
  const wrong = figures.filter((figure) => figure.result === "mismatch");
  const unchecked = figures.filter((figure) => figure.result === "not_checked");
  const unmatched = figures.length === 0 ? (verification.unverified_numbers ?? []) : [];
  const Icon = agrees ? Check : CircleAlert;
  return (
    <div
      data-status={verification.status}
      className={cn(
        "flex items-start gap-2.5 rounded-md border-l-2 px-3 py-2 text-sm leading-5",
        agrees
          ? "border-success-text bg-success-soft text-success-text"
          : "border-warning-text bg-warning-soft text-warning-text",
      )}
    >
      <Icon className="mt-0.5 size-4 shrink-0" strokeWidth={agrees ? 3 : 2} aria-hidden="true" />
      <div className="min-w-0">
        <p className="font-medium">{verificationSummary(verification)}</p>
        {wrong.length > 0 ? <FigureList figures={wrong} /> : null}
        {unmatched.length > 0 ? (
          <p className="mt-0.5 wrap-break-word">
            Not matched: <span className="tabular font-semibold">{unmatched.join(", ")}</span>
          </p>
        ) : null}
        {unchecked.length > 0 ? (
          <details className="mt-1 text-foreground">
            <summary className="w-fit cursor-pointer rounded-sm underline decoration-input underline-offset-4 hover:decoration-current">
              {pluralize(unchecked.length, "figure")} not checked
            </summary>
            <FigureList figures={unchecked} />
          </details>
        ) : null}
      </div>
    </div>
  );
}
