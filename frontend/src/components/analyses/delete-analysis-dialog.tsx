"use client";

import type { ReactNode } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { errorMessage } from "@/lib/api/client";
import { useDeleteAnalysis } from "@/lib/query/hooks";

interface DeleteAnalysisDialogProps {
  /** The analysis to delete; the dialog is open while there is one. */
  analysisId: string | null;
  /** How the text names the analysis. */
  subject: ReactNode;
  onClose: () => void;
  onDeleted: () => void;
}

export function DeleteAnalysisDialog({
  analysisId,
  subject,
  onClose,
  onDeleted,
}: DeleteAnalysisDialogProps) {
  const remove = useDeleteAnalysis();

  const confirm = () => {
    if (!analysisId) return;
    remove.mutate(analysisId, {
      onSuccess: () => {
        toast.success("Analysis deleted");
        onDeleted();
      },
      onError: (error) => {
        toast.error(errorMessage(error, "The analysis could not be deleted."));
        onClose();
      },
    });
  };

  return (
    <ConfirmDialog
      open={analysisId !== null}
      onOpenChange={(open) => (open ? undefined : onClose())}
      title="Delete this analysis?"
      description={
        <>
          {subject} and every report it produced will be permanently deleted. The dataset is kept.
        </>
      }
      confirmLabel="Delete analysis"
      pending={remove.isPending}
      onConfirm={confirm}
    />
  );
}
