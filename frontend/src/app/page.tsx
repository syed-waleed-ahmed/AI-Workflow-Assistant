import { Check } from "lucide-react";
import Link from "next/link";
import { Logo } from "@/components/brand/logo";
import { LandingAuthLinks } from "@/components/landing/landing-auth-links";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { RefMark } from "@/components/reports/ref-mark";
import { FigureCheck, verificationSummary } from "@/components/reports/verification-badge";
import { Button } from "@/components/ui/button";
import sampleReportJson from "@/data/sample-report.json";
import type { ReportContent } from "@/lib/api/types";
import { formatInteger, formatNumber } from "@/lib/format";

// Real output of the backend for data/sample_sales.csv (src/data/sample-report.json).
const sampleReport = sampleReportJson as unknown as ReportContent;

const STEPS: { title: string; text: string }[] = [
  {
    title: "Upload a dataset",
    text: "A CSV, TSV, XLSX or XLS file. It is validated, parsed and profiled: column types, missing values, duplicates and a quality score.",
  },
  {
    title: "Ask a question",
    text: "In plain language. The AI model reads the column names and summary statistics and plans which computations to run.",
  },
  {
    title: "Tools compute the numbers",
    text: "Aggregations, time series, correlations and other analyses run as deterministic Python and pandas code on your data. You watch each step as it happens.",
  },
  {
    title: "Read a verified report",
    text: "The model writes the report from the computed results. Every figure in it is then checked against those results, and any that cannot be traced is flagged.",
  },
];

const FEATURES: { title: string; text: string }[] = [
  {
    title: "Computed, not generated",
    text: "Numbers in a report come from deterministic Python and pandas tools. The language model plans and writes; it does not do the arithmetic.",
  },
  {
    title: "Every figure verified",
    text: "Each figure in the summary, metrics and findings is compared with the computed results. Unverified figures are listed, not hidden.",
  },
  {
    title: "Provenance on every finding",
    text: "Metrics and findings cite evidence records. Open one to see the tool that ran, its arguments and the table it returned.",
  },
  {
    title: "Automatic data profiling",
    text: "On upload you get column kinds, missing-value rates, distinct counts, summary statistics and a list of data-quality issues.",
  },
  {
    title: "Follow-up questions",
    text: "Keep asking about the same dataset in one conversation. Each answer is a new report with its own evidence.",
  },
  {
    title: "Exports",
    text: "Download a report as Markdown, PDF or Excel, and any result table as CSV.",
  },
];

function SectionIntro({ id, title, text }: { id: string; title: string; text: string }) {
  return (
    <div className="max-w-2xl space-y-3">
      <h2
        id={id}
        className="font-serif text-[1.75rem] leading-tight font-semibold text-balance sm:text-[2rem]"
      >
        {title}
      </h2>
      <p className="font-serif text-lg leading-8 text-pretty text-muted-foreground">{text}</p>
    </div>
  );
}

/**
 * The product's central idea as a working paper: figures from a real report, each ticked and
 * cross-referenced to the computation it came from, and that computation's table with the
 * same reference and a tick on every value a figure agrees with.
 */
function WorkingPaper() {
  const reference = sampleReport.key_metrics[0]?.evidence_ids[0];
  const evidence = sampleReport.methodology.find((record) => record.id === reference);
  const table = evidence?.table;
  if (!evidence || !table) return null;

  const metrics = sampleReport.key_metrics.filter((metric) =>
    metric.evidence_ids.includes(evidence.id),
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
                <FigureCheck verified />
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
                      {stated.has(value) ? <FigureCheck verified className="flex" /> : null}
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
        </p>
      </div>
      <figcaption className="mt-3 text-sm leading-6 text-muted-foreground">
        Figures from a real report on the sample dataset, each ticked against the computation they
        came from ({evidence.id}).
      </figcaption>
    </figure>
  );
}

const SECTION_LINKS = [
  { href: "#how-it-works", label: "How it works" },
  { href: "#features", label: "Features" },
] as const;

export default function LandingPage() {
  return (
    <div className="flex flex-1 flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground"
      >
        Skip to content
      </a>

      <header className="sticky top-0 z-30 border-b border-border bg-background">
        <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-4 px-4 sm:px-6">
          <Link href="/" className="rounded-md" aria-label="AI Workflow Assistant home">
            <Logo className="[&>span:last-child]:hidden sm:[&>span:last-child]:inline" />
          </Link>
          <nav
            aria-label="Sections"
            className="ml-4 hidden items-center gap-5 text-sm text-muted-foreground md:flex"
          >
            {SECTION_LINKS.map((link) => (
              <a
                key={link.href}
                href={link.href}
                className="rounded-sm transition-colors hover:text-foreground"
              >
                {link.label}
              </a>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-1.5">
            <ThemeToggle />
            <LandingAuthLinks />
          </div>
        </div>
      </header>

      <main id="main-content" className="flex-1">
        <section aria-labelledby="hero-title" className="border-b border-border">
          <div className="mx-auto grid w-full max-w-6xl items-start gap-12 px-4 pt-12 pb-16 sm:px-6 sm:pt-20 lg:grid-cols-[minmax(0,1fr)_minmax(0,31rem)] lg:gap-16 lg:pb-24">
            <div className="max-w-xl space-y-6 lg:pt-4">
              <h1
                id="hero-title"
                className="font-serif text-[2.5rem] leading-[1.08] font-semibold tracking-[-0.01em] text-balance sm:text-5xl lg:text-[3.5rem]"
              >
                Ask questions of your spreadsheet. Get answers you can check.
              </h1>
              <p className="font-serif text-lg leading-8 text-pretty text-muted-foreground sm:text-xl sm:leading-9">
                Upload a CSV or Excel file and ask in plain language. An AI model plans the
                analysis, deterministic tools compute every number, and each figure in the report
                links to the calculation behind it.
              </p>
              <div className="flex flex-wrap gap-3 pt-1">
                <Button size="lg" asChild>
                  <Link href="/register">Create an account</Link>
                </Button>
                <Button size="lg" variant="outline" asChild>
                  <a href="#how-it-works">See how it works</a>
                </Button>
              </div>
              <p className="text-sm leading-6 text-muted-foreground">
                Works with CSV, TSV, XLSX and XLS files. Free to use, with daily limits.
              </p>
            </div>
            <WorkingPaper />
          </div>
        </section>

        <section aria-labelledby="how-it-works" className="border-b border-border">
          <div className="mx-auto w-full max-w-6xl space-y-10 px-4 py-16 sm:px-6 sm:py-20">
            <SectionIntro
              id="how-it-works"
              title="The model plans and writes. Code does the maths."
              text="Language models are good at deciding what to look at and explaining what was found. They are unreliable at arithmetic. So the two jobs are kept apart."
            />
            <ol className="grid border-b border-border sm:grid-cols-2 lg:grid-cols-4">
              {STEPS.map((step, index) => (
                <li
                  key={step.title}
                  className="space-y-2 border-t border-border py-5 sm:pr-5 sm:even:border-l sm:even:pl-5 lg:[&:not(:first-child)]:border-l lg:[&:not(:first-child)]:pl-5"
                >
                  <p className="flex items-baseline gap-3 text-base leading-6 font-semibold">
                    <span className="tabular text-accent-text">{index + 1}</span>
                    {step.title}
                  </p>
                  <p className="text-sm leading-6 text-muted-foreground">{step.text}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section aria-labelledby="features" className="border-b border-border">
          <div className="mx-auto w-full max-w-6xl space-y-10 px-4 py-16 sm:px-6 sm:py-20">
            <SectionIntro
              id="features"
              title="A report you can audit"
              text="Not a chat transcript: a structured report with metrics, findings, charts, recommendations and the full method behind them."
            />
            <ul className="grid gap-x-12 md:grid-cols-2">
              {FEATURES.map((feature) => (
                <li key={feature.title} className="space-y-1.5 border-t border-border py-5">
                  <h3 className="text-base leading-6 font-semibold">{feature.title}</h3>
                  <p className="max-w-[60ch] text-sm leading-6 text-muted-foreground">
                    {feature.text}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section aria-labelledby="cta" className="bg-surface">
          <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-16 sm:px-6 lg:flex-row lg:items-end lg:justify-between">
            <div className="max-w-2xl space-y-3">
              <h2
                id="cta"
                className="font-serif text-[1.75rem] leading-tight font-semibold text-balance sm:text-[2rem]"
              >
                Try it on your own data
              </h2>
              <p className="font-serif text-lg leading-8 text-pretty text-muted-foreground">
                Create an account, upload a file or use the sample dataset, and ask your first
                question. An analysis usually takes one to two minutes.
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap gap-3">
              <Button size="lg" asChild>
                <Link href="/register">Create an account</Link>
              </Button>
              <Button size="lg" variant="outline" asChild>
                <Link href="/login">Sign in</Link>
              </Button>
            </div>
          </div>
        </section>
      </main>

      <footer className="border-t border-border">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-4 px-4 py-8 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <Logo className="text-foreground" />
          <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2">
            {SECTION_LINKS.map((link) => (
              <a
                key={link.href}
                href={link.href}
                className="rounded-sm transition-colors hover:text-foreground"
              >
                {link.label}
              </a>
            ))}
            <Link href="/login" className="rounded-sm transition-colors hover:text-foreground">
              Sign in
            </Link>
            <Link href="/register" className="rounded-sm transition-colors hover:text-foreground">
              Create an account
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
