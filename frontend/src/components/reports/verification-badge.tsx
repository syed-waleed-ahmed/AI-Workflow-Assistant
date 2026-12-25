import { Check, CircleAlert } from "lucide-react";
import type { Verification } from "@/lib/api/types";
import { pluralize } from "@/lib/format";
import { cn } from "@/lib/utils";

/** The headline sentence for a verification outcome. */
export function verificationSummary(verification: Verification): string {
  const checked = verification.numbers_checked;
  const unverified = verification.unverified_numbers?.length ?? 0;
  if (verification.status === "verified") {
    if (checked === 0) return "No numeric figures needed verification";
    if (checked === 1) return "The 1 figure in this report was verified against computed results";
    return `All ${pluralize(checked, "figure")} verified against computed results`;
  }
  return `Partially verified: ${unverified} of ${pluralize(checked, "figure")} could not be traced to a computation`;
}

/**
 * Whether a stated figure contains one of the numbers verification could not trace. The
 * check is by text, as verification reports them, so it errs towards flagging a figure.
 */
export function isFigureUnverified(value: string, verification: Verification): boolean {
  if (verification.status === "verified") return false;
  return (verification.unverified_numbers ?? []).some(
    (number) => number.length > 0 && value.includes(number),
  );
}

/**
 * The tick an auditor puts beside a checked figure, or a warning mark when the figure could
 * not be matched to a computed value.
 */
export function FigureCheck({ verified, className }: { verified: boolean; className?: string }) {
  return verified ? (
    <span
      className={cn("inline-flex shrink-0 text-primary", className)}
      title="Matches a computed result"
    >
      <Check className="size-4" strokeWidth={3} aria-hidden="true" />
      <span className="sr-only">Verified</span>
    </span>
  ) : (
    <span
      className={cn("inline-flex shrink-0 text-warning-text", className)}
      title="Not matched to a computed result"
    >
      <CircleAlert className="size-4" aria-hidden="true" />
      <span className="sr-only">Not verified</span>
    </span>
  );
}

/**
 * States whether every figure in the report was matched to a value computed by the analysis
 * tools. Unverified figures are listed rather than hidden.
 */
export function VerificationBadge({
  verification,
  className,
}: {
  verification: Verification;
  className?: string;
}) {
  const verified = verification.status === "verified";
  const unverified = verification.unverified_numbers ?? [];
  return (
    <div
      data-status={verification.status}
      className={cn(
        "flex items-start gap-2.5 rounded-md border-l-2 px-3 py-2 text-sm leading-5",
        verified
          ? "border-primary bg-success-soft text-success-text"
          : "border-warning-text bg-warning-soft text-warning-text",
        className,
      )}
    >
      {verified ? (
        <Check className="mt-0.5 size-4 shrink-0" strokeWidth={3} aria-hidden="true" />
      ) : (
        <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      )}
      <div className="min-w-0">
        <p className="font-medium">{verificationSummary(verification)}</p>
        {!verified && unverified.length > 0 ? (
          <p className="mt-0.5 wrap-break-word">
            Unverified: <span className="tabular font-semibold">{unverified.join(", ")}</span>
          </p>
        ) : null}
      </div>
    </div>
  );
}
