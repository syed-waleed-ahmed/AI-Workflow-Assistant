"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useShown } from "@/lib/use-shown";
import { DatasetUploader } from "./dataset-uploader";

interface UploadDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Uploads a dataset and then opens it. The dialog stays open while a file is on its way. */
export function UploadDialog({ open, onOpenChange }: UploadDialogProps) {
  const router = useRouter();
  const shown = useShown();
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent
        hideClose={busy}
        onInteractOutside={(event) => (busy ? event.preventDefault() : undefined)}
      >
        <DialogHeader>
          <DialogTitle>Upload a dataset</DialogTitle>
          <DialogDescription>
            The file is parsed and profiled on upload, then stored privately in your account.
          </DialogDescription>
        </DialogHeader>
        <DatasetUploader
          onBusyChange={setBusy}
          onUploaded={(dataset) => {
            onOpenChange(false);
            if (shown.current) router.push(`/app/datasets/${dataset.id}`);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
