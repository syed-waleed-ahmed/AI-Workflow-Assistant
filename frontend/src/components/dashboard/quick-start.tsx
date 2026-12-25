"use client";

import { Plus } from "lucide-react";
import { useState } from "react";
import { QuestionComposer } from "@/components/analyses/question-composer";
import { useStartAnalysis } from "@/components/analyses/use-start-analysis";
import { UploadDialog } from "@/components/datasets/upload-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { DatasetSummary } from "@/lib/api/types";
import { formatInteger } from "@/lib/format";
import { useDatasetSuggestions } from "@/lib/query/hooks";

/** Asks a question about one of the latest datasets without leaving the dashboard. */
export function QuickStart({
  datasets,
  limitReached,
}: {
  datasets: readonly DatasetSummary[];
  limitReached: boolean;
}) {
  const [selected, setSelected] = useState<string>(datasets[0]?.id ?? "");
  const [uploadOpen, setUploadOpen] = useState(false);
  const datasetId = datasets.some((dataset) => dataset.id === selected)
    ? selected
    : (datasets[0]?.id ?? "");
  const suggestions = useDatasetSuggestions(datasetId || undefined);
  const { start, pending } = useStartAnalysis();

  return (
    <Card>
      <CardHeader className="gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <CardTitle>Start an analysis</CardTitle>
          <CardDescription>Pick a dataset and ask a question about it.</CardDescription>
        </div>
        <Button variant="outline" size="sm" className="w-fit" onClick={() => setUploadOpen(true)}>
          <Plus aria-hidden="true" />
          Upload dataset
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex max-w-md flex-col gap-1.5">
          <Label htmlFor="quick-start-dataset">Dataset</Label>
          <NativeSelect
            id="quick-start-dataset"
            value={datasetId}
            onChange={(event) => setSelected(event.target.value)}
          >
            {datasets.map((dataset) => (
              <option key={dataset.id} value={dataset.id}>
                {dataset.name} ({formatInteger(dataset.row_count)} rows)
              </option>
            ))}
          </NativeSelect>
        </div>
        <QuestionComposer
          label="Question about the selected dataset"
          placeholder="For example: which regions are underperforming, and why?"
          onSubmit={(question) => start(datasetId, question)}
          pending={pending}
          disabled={limitReached || !datasetId}
          disabledReason="You have reached the analysis limit for the last 24 hours."
          suggestions={limitReached ? [] : (suggestions.data?.questions ?? []).slice(0, 3)}
        />
      </CardContent>
      <UploadDialog open={uploadOpen} onOpenChange={setUploadOpen} />
    </Card>
  );
}
