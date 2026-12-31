"use client";

import { TextLink } from "@/components/common/links";
import { NativeSelect, Textarea } from "@/components/ui/input";
import { useUsage } from "@/lib/query/hooks";
import { useSetups } from "@/lib/query/setup-hooks";
import { MAX_LENGTH } from "@/lib/workflows/limits";
import { SettingField } from "../field";
import { TableSelect } from "../table-select";
import type { FormProps } from "./form-props";

/** A step in which the AI analyst answers a question about a table. */
export function AnalyseForm({ step, onChange }: FormProps<"analyse">) {
  const { config } = step;
  const usage = useUsage().data;
  const setups = useSetups();
  const items = setups.data?.items ?? [];
  const chosen = config.setup_id ?? "";
  const listed = items.some((item) => item.id === chosen);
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
      <SettingField
        label="Set-up"
        place="config.setup_id"
        hint={
          <>
            What you saved for the analyst to keep to. The analysis of a run takes a copy of the
            set-up as it is then. <TextLink href="/app/setups">Set-ups</TextLink>
          </>
        }
      >
        {(control) => (
          <NativeSelect
            {...control}
            value={chosen}
            onChange={(event) =>
              onChange({ ...config, setup_id: event.target.value || null }, "config.setup_id")
            }
          >
            <option value="">{setups.isPending ? "Loading your set-ups…" : "None"}</option>
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
            {chosen && !listed ? (
              <option value={chosen}>
                {setups.isSuccess ? "A set-up that no longer exists" : "The chosen set-up"}
              </option>
            ) : null}
          </NativeSelect>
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
