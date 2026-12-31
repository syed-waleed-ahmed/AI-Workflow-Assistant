import type { UsageHistory } from "@/lib/api/types";
import { formatInteger } from "@/lib/format";
import { tokenTotals } from "@/lib/usage-history";

interface Figure {
  label: string;
  value: string;
  note: string;
}

/** "4 completed, 1 failed": the parts that are not zero, in the order given. */
function parts(counts: readonly (readonly [number, string])[]): string {
  const named = counts.filter(([count]) => count > 0);
  if (named.length === 0) return "None in this period";
  return named.map(([count, word]) => `${formatInteger(count)} ${word}`).join(", ");
}

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 4,
});

function figuresOf(history: UsageHistory): Figure[] {
  const { analyses, runs, cost } = history;
  const tokens = tokenTotals(history);
  const figures: Figure[] = [
    {
      label: "Analyses",
      value: formatInteger(analyses.total),
      note: parts([
        [analyses.completed, "completed"],
        [analyses.failed, "failed"],
        [analyses.cancelled, "cancelled"],
      ]),
    },
  ];
  if (runs) {
    figures.push({
      label: "Workflow runs",
      value: formatInteger(runs.total),
      note: parts([
        [runs.succeeded, "succeeded"],
        [runs.failed, "failed"],
        [runs.cancelled, "cancelled"],
        [runs.in_progress, "in progress"],
      ]),
    });
  }
  figures.push(
    {
      label: "Requests to the AI model",
      value: formatInteger(tokens.calls),
      note:
        tokens.calls === 0
          ? "None in this period"
          : tokens.failed === 0
            ? "All were answered"
            : `${formatInteger(tokens.failed)} not answered`,
    },
    {
      label: "Tokens",
      value: formatInteger(tokens.prompt + tokens.completion),
      note:
        tokens.calls === 0
          ? "None in this period"
          : `${formatInteger(tokens.prompt)} sent, ${formatInteger(tokens.cached)} of them from the cache; ${formatInteger(tokens.completion)} written`,
    },
  );
  if (cost) {
    figures.push({
      label: "Estimated cost",
      value: dollars.format(cost.amount),
      note: "Tokens times the prices this server is set to. Not a bill.",
    });
  }
  return figures;
}

/** The totals of the period as one ruled row. */
export function UsageSummary({ history }: { history: UsageHistory }) {
  return (
    <dl className="grid grid-cols-1 overflow-hidden rounded-lg border border-border sm:grid-cols-2 lg:grid-flow-col lg:auto-cols-fr lg:grid-cols-none">
      {figuresOf(history).map((figure) => (
        <div
          key={figure.label}
          className="flex min-w-0 flex-col gap-0.5 border-b border-border px-4 py-3 last:border-b-0 sm:[&:nth-child(odd)]:border-r lg:border-r lg:border-b-0 lg:last:border-r-0"
        >
          <dt className="text-sm leading-5 text-muted-foreground">{figure.label}</dt>
          <dd className="tabular text-2xl leading-8 font-semibold tracking-tight">
            {figure.value}
          </dd>
          <dd className="text-xs leading-5 text-muted-foreground">{figure.note}</dd>
        </div>
      ))}
    </dl>
  );
}
