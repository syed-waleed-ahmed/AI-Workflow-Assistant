"use client";

import { useRouter } from "next/navigation";
import { DatasetUploader } from "@/components/datasets/dataset-uploader";
import { useShown } from "@/lib/use-shown";

const STEPS = [
  {
    title: "Upload a dataset",
    text: "CSV, TSV or Excel. It is validated, profiled and stored privately in your account.",
  },
  {
    title: "Ask a question",
    text: "In plain language. The assistant plans the analysis and runs deterministic computations on your data.",
  },
  {
    title: "Read a checked report",
    text: "Figures are compared with the computed results, and each finding links to the calculation behind it.",
  },
] as const;

/** What a new account sees: the three steps, and the uploader for the first of them. */
export function Onboarding() {
  const router = useRouter();
  const shown = useShown();
  return (
    <section aria-labelledby="onboarding-title" className="space-y-6">
      <div className="space-y-1">
        <h2 id="onboarding-title" className="text-base font-semibold">
          Get started
        </h2>
        <p className="text-sm text-muted-foreground">
          You have no datasets yet. Upload one, or use the sample, to run your first analysis.
        </p>
      </div>
      <ol className="grid border-y border-border md:grid-cols-3">
        {STEPS.map((step, index) => (
          <li
            key={step.title}
            className="flex gap-3 border-b border-border py-4 last:border-b-0 md:border-b-0 md:px-5 md:first:pl-0 md:not-first:border-l"
          >
            <span className="tabular text-sm leading-5 font-semibold text-accent-text">
              {index + 1}
            </span>
            <div className="space-y-1">
              <p className="text-sm leading-5 font-semibold">{step.title}</p>
              <p className="text-sm leading-6 text-muted-foreground">{step.text}</p>
            </div>
          </li>
        ))}
      </ol>
      <DatasetUploader
        onUploaded={(dataset) => {
          if (shown.current) router.push(`/app/analyses/new?dataset=${dataset.id}`);
        }}
      />
    </section>
  );
}
