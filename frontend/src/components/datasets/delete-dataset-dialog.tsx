"use client";

import { toast } from "sonner";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { errorMessage } from "@/lib/api/client";
import type { DatasetSummary } from "@/lib/api/types";
import { useDeleteDataset } from "@/lib/query/hooks";

interface DeleteDatasetDialogProps {
  /** The dataset to delete; the dialog is open while there is one. */
  dataset: DatasetSummary | null;
  onClose: () => void;
  onDeleted: () => void;
}

export function DeleteDatasetDialog({ dataset, onClose, onDeleted }: DeleteDatasetDialogProps) {
  const remove = useDeleteDataset();

  const confirm = () => {
    if (!dataset) return;
    remove.mutate(dataset.id, {
      onSuccess: () => {
        toast.success(`Deleted “${dataset.name}”`);
        onDeleted();
      },
      onError: (error) => {
        toast.error(errorMessage(error, "The dataset could not be deleted."));
        onClose();
      },
    });
  };

  return (
    <ConfirmDialog
      open={dataset !== null}
      onOpenChange={(open) => (open ? undefined : onClose())}
      title={`Delete “${dataset?.name ?? ""}”?`}
      description="The stored file and its profile will be permanently deleted. Existing analyses and reports are kept, but you will not be able to ask follow-up questions on them."
      confirmLabel="Delete dataset"
      pending={remove.isPending}
      onConfirm={confirm}
    />
  );
}
