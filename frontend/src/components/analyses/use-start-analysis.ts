"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { errorMessage } from "@/lib/api/client";
import { useCreateAnalysis } from "@/lib/query/hooks";
import { useShown } from "@/lib/use-shown";

/** Why a new analysis could not be queued, in words that say what to do next. */
export function startAnalysisError(error: unknown): string {
  return errorMessage(error, "The analysis could not be started. Please try again.");
}

/** Queues an analysis and opens its workspace, unless the person has gone elsewhere meanwhile. */
export function useStartAnalysis() {
  const router = useRouter();
  const create = useCreateAnalysis();
  const shown = useShown();

  const start = async (datasetId: string, question: string, setupId: string | null = null) => {
    try {
      const analysis = await create.mutateAsync({
        dataset_id: datasetId,
        question,
        ...(setupId ? { setup_id: setupId } : null),
      });
      const open = () => router.push(`/app/analyses/${analysis.id}`);
      if (shown.current) open();
      else toast.success("Your analysis has started", { action: { label: "Open", onClick: open } });
      return analysis;
    } catch (error) {
      toast.error(startAnalysisError(error));
      throw error;
    }
  };

  return { start, pending: create.isPending };
}
