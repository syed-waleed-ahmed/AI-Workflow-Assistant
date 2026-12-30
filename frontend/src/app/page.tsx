import Link from "next/link";
import { SkipLink } from "@/components/common/links";
import { LandingFooter, LandingHeader } from "@/components/landing/landing-frame";
import { WorkingPaper } from "@/components/landing/working-paper";
import { Button } from "@/components/ui/button";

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
    title: "Read a checked report",
    text: "The model writes the report from the computed results. Key metrics are copied from those results, figures in the text are compared with them, and any that do not agree are flagged.",
  },
];

const FEATURES: { title: string; text: string }[] = [
  {
    title: "Computed, not generated",
    text: "Numbers in a report come from deterministic Python and pandas tools. The language model plans and writes; it does not do the arithmetic.",
  },
  {
    title: "Figures checked in context",
    text: "A figure has to match the result it cites in value, unit and direction, and for the group and period the sentence names. What does not agree is listed with the reason, and so is what could not be checked.",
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

function Hero() {
  return (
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
            Upload a CSV or Excel file and ask in plain language. An AI model plans the analysis,
            deterministic tools compute the numbers, and each finding in the report links to the
            calculation behind it.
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
  );
}

function HowItWorks() {
  return (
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
              className="space-y-2 border-t border-border py-5 sm:pr-5 sm:even:border-l sm:even:pl-5 lg:not-first:border-l lg:not-first:pl-5"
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
  );
}

function Features() {
  return (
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
              <p className="max-w-[60ch] text-sm leading-6 text-muted-foreground">{feature.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function CallToAction() {
  return (
    <section aria-labelledby="cta" className="bg-surface">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-16 sm:px-6 lg:flex-row lg:items-end lg:justify-between">
        <SectionIntro
          id="cta"
          title="Try it on your own data"
          text="Create an account, upload a file or use the sample dataset, and ask your first question. An analysis usually takes one to two minutes."
        />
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
  );
}

export default function LandingPage() {
  return (
    <div className="flex flex-1 flex-col">
      <SkipLink />
      <LandingHeader />
      <main id="main-content" className="flex-1">
        <Hero />
        <HowItWorks />
        <Features />
        <CallToAction />
      </main>
      <LandingFooter />
    </div>
  );
}
