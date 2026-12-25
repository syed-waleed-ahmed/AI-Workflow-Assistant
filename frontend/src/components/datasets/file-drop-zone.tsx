import { FlaskConical, Upload } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import { Button } from "@/components/ui/button";
import type { Usage } from "@/lib/api/types";
import { ACCEPT_ATTRIBUTE } from "@/lib/api/upload";
import { formatBytes, formatInteger } from "@/lib/format";
import { cn } from "@/lib/utils";

interface FileDropZoneProps {
  /** The account's limits, shown once they are known. */
  limits: Usage | undefined;
  onFile: (file: File) => void;
  onSample: () => void;
  loadingSample: boolean;
}

/** Offers the three ways to a dataset: drop a file, choose one, or take the bundled sample. */
export function FileDropZone({ limits, onFile, onSample, loadingSample }: FileDropZoneProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) onFile(file);
  };

  return (
    <div
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
      data-dragging={dragging}
      className={cn(
        "flex flex-col items-center gap-3 rounded-lg border border-dashed border-input px-6 py-8 text-center transition-colors",
        dragging && "border-ring bg-accent-soft",
      )}
    >
      <span className="flex size-10 items-center justify-center rounded-md bg-muted text-muted-foreground">
        <Upload className="size-5" aria-hidden="true" />
      </span>
      <div className="space-y-1">
        <p className="text-sm font-medium">Drag a file here, or choose one</p>
        <p className="text-xs leading-5 text-muted-foreground">
          CSV, TSV, XLSX or XLS
          {limits
            ? `, up to ${formatBytes(limits.max_upload_bytes)}, up to ${formatInteger(limits.max_rows)} rows and ${formatInteger(limits.max_columns)} columns`
            : ""}
        </p>
      </div>
      <input
        ref={inputRef}
        type="file"
        accept={ACCEPT_ATTRIBUTE}
        className="sr-only"
        aria-label="Choose a dataset file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) onFile(file);
        }}
      />
      <div className="flex flex-wrap justify-center gap-2">
        <Button size="sm" onClick={() => inputRef.current?.click()}>
          Choose file
        </Button>
        <Button variant="outline" size="sm" onClick={onSample} loading={loadingSample}>
          {loadingSample ? null : <FlaskConical aria-hidden="true" />}
          Try the sample dataset
        </Button>
      </div>
    </div>
  );
}
