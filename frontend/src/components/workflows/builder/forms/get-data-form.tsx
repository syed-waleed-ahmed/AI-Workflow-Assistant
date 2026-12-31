"use client";

import { useId, type ReactNode } from "react";
import { TextLink } from "@/components/common/links";
import { Input, NativeSelect, Textarea } from "@/components/ui/input";
import type { StepOf } from "@/lib/api/types";
import { formatInteger } from "@/lib/format";
import { useDataset, useDatasets } from "@/lib/query/hooks";
import { MAX_LENGTH } from "@/lib/workflows/limits";
import { ConnectionSelect } from "../connection-select";
import { SettingField } from "../field";
import type { FormProps } from "./form-props";

type Config = StepOf<"get_data">["config"];
type Source = Config["source"];

const SOURCES: readonly (readonly [Source, string])[] = [
  ["dataset", "A dataset you uploaded"],
  ["newest_dataset", "The newest dataset with a name"],
  ["url", "A file from the web"],
  ["postgresql", "A PostgreSQL query"],
];

/** The settings of a source before anything is filled in. */
function emptyConfig(source: Source): Config {
  switch (source) {
    case "dataset":
      return { source, dataset_id: null };
    case "newest_dataset":
      return { source, name: "" };
    case "url":
      return { source, url: "", connection_id: null, sheet: "" };
    case "postgresql":
      return { source, connection_id: null, sql: "" };
  }
}

/** As many as the analyses page offers. */
const LISTED = { limit: 100 };

function useDatasetList() {
  const datasets = useDatasets(LISTED);
  return { datasets, items: datasets.data?.items ?? [] };
}

interface DatasetFieldProps {
  value: string | null | undefined;
  onChange: (dataset: string | null) => void;
}

function DatasetField({ value, onChange }: DatasetFieldProps) {
  const { datasets, items } = useDatasetList();
  const current = value ?? "";
  const listed = items.find((item) => item.id === current);
  // A dataset further down than the list goes still has a name.
  const other = useDataset(current && datasets.isSuccess && !listed ? current : undefined);

  let hint: ReactNode = null;
  if (datasets.isError) {
    hint = "Your datasets could not be loaded.";
  } else if (datasets.isSuccess && items.length === 0) {
    hint = (
      <>
        You have no dataset yet. <TextLink href="/app/datasets">Upload one under Datasets</TextLink>
      </>
    );
  } else if (listed) {
    hint = (
      <span className="tabular">
        {formatInteger(listed.row_count)} rows × {formatInteger(listed.column_count)} columns
      </span>
    );
  }
  return (
    <SettingField label="Dataset" place="config.dataset_id" hint={hint}>
      {(control) => (
        <NativeSelect
          {...control}
          value={current}
          onChange={(event) => onChange(event.target.value || null)}
        >
          <option value="">
            {datasets.isPending ? "Loading your datasets…" : "Choose a dataset"}
          </option>
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
          {current && !listed ? (
            <option value={current}>
              {other.data?.name ??
                (other.isError ? "A dataset that no longer exists" : "The chosen dataset")}
            </option>
          ) : null}
        </NativeSelect>
      )}
    </SettingField>
  );
}

function NewestField({ value, onChange }: { value: string; onChange: (name: string) => void }) {
  const id = useId();
  const { items } = useDatasetList();
  const names = [...new Set(items.map((item) => item.name))];
  return (
    <SettingField
      label="Name of the dataset"
      place="config.name"
      hint="Every run uses the dataset with this name that was uploaded last. Upload a new file under the same name, and the next run works on it."
    >
      {(control) => (
        <>
          <Input
            {...control}
            list={names.length > 0 ? id : undefined}
            autoComplete="off"
            maxLength={MAX_LENGTH.datasetName}
            value={value}
            onChange={(event) => onChange(event.target.value)}
          />
          {names.length > 0 ? (
            <datalist id={id}>
              {names.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          ) : null}
        </>
      )}
    </SettingField>
  );
}

/** Where a step gets its data: an uploaded dataset, a file on the web or a database. */
export function GetDataForm({ step, onChange }: FormProps<"get_data">) {
  const { config } = step;
  return (
    <>
      <SettingField label="Where the data comes from">
        {(control) => (
          <NativeSelect
            {...control}
            value={config.source}
            onChange={(event) => onChange(emptyConfig(event.target.value as Source))}
          >
            {SOURCES.map(([source, label]) => (
              <option key={source} value={source}>
                {label}
              </option>
            ))}
          </NativeSelect>
        )}
      </SettingField>

      {config.source === "dataset" ? (
        <DatasetField
          value={config.dataset_id}
          onChange={(dataset_id) => onChange({ ...config, dataset_id })}
        />
      ) : null}

      {config.source === "newest_dataset" ? (
        <NewestField
          value={config.name}
          onChange={(name) => onChange({ ...config, name }, "config.name")}
        />
      ) : null}

      {config.source === "url" ? (
        <>
          <SettingField
            label="Web address"
            place="config.url"
            hint="The address of a CSV or Excel file. It is used as it is written. A user name or password belongs in a connection, not here."
          >
            {(control) => (
              <Input
                {...control}
                inputMode="url"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="https://"
                maxLength={MAX_LENGTH.url}
                value={config.url}
                onChange={(event) => onChange({ ...config, url: event.target.value }, "config.url")}
              />
            )}
          </SettingField>
          <ConnectionSelect
            kind="http"
            none="None: the address needs no sign-in"
            value={config.connection_id}
            onChange={(connection_id) => onChange({ ...config, connection_id })}
          />
          <SettingField
            label="Sheet"
            place="config.sheet"
            hint="Only for a workbook with several sheets: the name of the one to read."
          >
            {(control) => (
              <Input
                {...control}
                autoComplete="off"
                maxLength={MAX_LENGTH.sheet}
                value={config.sheet}
                onChange={(event) =>
                  onChange({ ...config, sheet: event.target.value }, "config.sheet")
                }
              />
            )}
          </SettingField>
        </>
      ) : null}

      {config.source === "postgresql" ? (
        <>
          <ConnectionSelect
            kind="postgresql"
            value={config.connection_id}
            onChange={(connection_id) => onChange({ ...config, connection_id })}
          />
          <SettingField
            label="SQL query"
            place="config.sql"
            hint="The rows it returns are the table of this step. It runs as it is written: values of other steps are not filled in."
          >
            {(control) => (
              <Textarea
                {...control}
                rows={6}
                spellCheck={false}
                autoCapitalize="none"
                maxLength={MAX_LENGTH.sql}
                className="font-mono text-[13px]"
                value={config.sql}
                onChange={(event) => onChange({ ...config, sql: event.target.value }, "config.sql")}
              />
            )}
          </SettingField>
        </>
      ) : null}
    </>
  );
}
