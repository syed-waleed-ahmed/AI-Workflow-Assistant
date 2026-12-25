"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";
import { InlineError } from "@/components/common/states";
import { ApiError, errorMessage } from "@/lib/api/client";
import type { Dataset } from "@/lib/api/types";
import { sheetChoices, validateUploadFile } from "@/lib/api/upload";
import { useUploadDataset, useUsage } from "@/lib/query/hooks";
import { FileDropZone } from "./file-drop-zone";
import { SheetPicker } from "./sheet-picker";
import { UploadProgress } from "./upload-progress";

const SAMPLE_DATASET_URL = "/samples/sample_sales.csv";
const SAMPLE_DATASET_NAME = "sample_sales.csv";

type Phase =
  | { kind: "idle" }
  | { kind: "uploading"; file: File; fraction: number }
  | { kind: "sheets"; file: File; sheets: string[] };

interface DatasetUploaderProps {
  onUploaded: (dataset: Dataset) => void;
  /** Reports whether an upload is in flight, so a surrounding dialog can block closing. */
  onBusyChange?: (busy: boolean) => void;
}

/**
 * Chooses a file (picker, drag-and-drop or the bundled sample), uploads it with real progress,
 * and handles the two follow-up states the API can ask for: picking a sheet from a multi-sheet
 * workbook, and showing why a file was rejected.
 */
export function DatasetUploader({ onUploaded, onBusyChange }: DatasetUploaderProps) {
  const abortRef = useRef<AbortController | null>(null);
  const usage = useUsage();
  const upload = useUploadDataset();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [error, setError] = useState<string | null>(null);
  const [loadingSample, setLoadingSample] = useState(false);

  const start = async (file: File, sheet?: string) => {
    const problem = validateUploadFile(file, usage.data?.max_upload_bytes);
    if (problem) {
      setError(problem);
      setPhase({ kind: "idle" });
      return;
    }
    setError(null);
    setPhase({ kind: "uploading", file, fraction: 0 });
    onBusyChange?.(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const dataset = await upload.mutateAsync({
        file,
        sheet,
        signal: controller.signal,
        onProgress: (fraction) => setPhase({ kind: "uploading", file, fraction }),
      });
      setPhase({ kind: "idle" });
      toast.success(`Uploaded “${dataset.name}”`);
      onUploaded(dataset);
    } catch (cause) {
      const sheets = sheetChoices(cause);
      if (sheets && sheets.length > 0) {
        setPhase({ kind: "sheets", file, sheets });
      } else {
        setPhase({ kind: "idle" });
        if (!(cause instanceof ApiError && cause.code === "aborted")) {
          setError(errorMessage(cause, "The upload failed. Please try again."));
        }
      }
    } finally {
      abortRef.current = null;
      onBusyChange?.(false);
    }
  };

  const uploadSample = async () => {
    setError(null);
    setLoadingSample(true);
    try {
      const response = await fetch(SAMPLE_DATASET_URL);
      if (!response.ok) throw new Error("sample unavailable");
      // Raw bytes rather than a Blob: every File implementation accepts an ArrayBuffer part,
      // whereas a Blob from one implementation is not always recognised by another.
      const bytes = await response.arrayBuffer();
      setLoadingSample(false);
      await start(new File([bytes], SAMPLE_DATASET_NAME, { type: "text/csv" }));
    } catch {
      setLoadingSample(false);
      setError("The sample dataset could not be loaded. Please try again.");
    }
  };

  if (phase.kind === "uploading") {
    return (
      <UploadProgress
        file={phase.file}
        fraction={phase.fraction}
        onCancel={() => abortRef.current?.abort()}
      />
    );
  }
  if (phase.kind === "sheets") {
    return (
      <SheetPicker
        file={phase.file}
        sheets={phase.sheets}
        onPick={(sheet) => void start(phase.file, sheet)}
        onCancel={() => setPhase({ kind: "idle" })}
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <FileDropZone
        limits={usage.data}
        onFile={(file) => void start(file)}
        onSample={() => void uploadSample()}
        loadingSample={loadingSample}
      />
      <InlineError>{error}</InlineError>
      <p className="text-xs leading-5 text-muted-foreground">
        Files are validated before they are stored. Spreadsheet formulas and macros are never
        executed. The sample is a 2,400-row sales dataset bundled with this app.
      </p>
    </div>
  );
}
