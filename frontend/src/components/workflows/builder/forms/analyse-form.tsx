"use client";

import { Textarea } from "@/components/ui/input";
import { useUsage } from "@/lib/query/hooks";
import { MAX_LENGTH } from "@/lib/workflows/limits";
import { SettingField } from "../field";
import { TableSelect } from "../table-select";
import type { FormProps } from "./form-props";

/** A step in which the AI analyst answers a question about a table. */
export function AnalyseForm({ step, onChange }: FormProps<"analyse">) {
  const { config } = step;
  const usage = useUsage().data;
  return (
    <>
      <TableSelect value={config.input} onChange={(input) => onChange({ ...config, input })} />
      <SettingField
        label="Question"
        place="config.question"
        hint="The analyst answers it with a report whose figures are checked. It is asked as it is written: values of other steps are not filled in."
      >
        {(control) => (
          <Textarea
            {...control}
            rows={4}
            maxLength={MAX_LENGTH.question}
            value={config.question}
            onChange={(event) =>
              onChange({ ...config, question: event.target.value }, "config.question")
            }
          />
        )}
      </SettingField>
      <p className="rounded-md bg-surface px-3 py-2 text-sm leading-6 text-muted-foreground">
        Every run of this step counts as one analysis of your daily allowance, in a test too.
        {usage ? (
          <>
            {" "}
            <span className="tabular">
              You have used {usage.analyses_today} of {usage.daily_analysis_limit} analyses in the
              last 24 hours.
            </span>
          </>
        ) : null}
      </p>
    </>
  );
}
