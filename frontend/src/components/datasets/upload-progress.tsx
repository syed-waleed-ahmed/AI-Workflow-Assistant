import { FileSpreadsheet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { formatBytes } from "@/lib/format";

interface UploadProgressProps {
  file: File;
  /** Share of the bytes sent, from 0 to 1. */
  fraction: number;
  onCancel: () => void;
}

export function UploadProgress({ file, fraction, onCancel }: UploadProgressProps) {
  // All bytes are sent, and the server is validating: that has no measurable progress.
  const sent = fraction >= 1;
  const percent = Math.round(fraction * 100);
  return (
    <div className="flex flex-col gap-4 rounded-lg border border-border p-5">
      <div className="flex items-start gap-3">
        <FileSpreadsheet
          className="mt-0.5 size-5 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{file.name}</p>
          <p className="tabular text-xs text-muted-foreground">{formatBytes(file.size)}</p>
        </div>
      </div>
      <div className="space-y-1.5">
        <Progress value={sent ? null : percent} aria-label="Upload progress" />
        <p className="tabular text-xs text-muted-foreground" role="status" aria-live="polite">
          {sent ? "Upload complete. Validating and profiling the data…" : `Uploading… ${percent}%`}
        </p>
      </div>
      <div>
        <Button variant="outline" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
