"use client";

import { Database, MoreHorizontal, SlidersHorizontal, Square, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/common/page-header";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { errorMessage } from "@/lib/api/client";
import type { Analysis, AnalysisStatus } from "@/lib/api/types";
import { isActiveStatus } from "@/lib/api/types";
import { formatDateTime } from "@/lib/format";
import { useCancelAnalysis } from "@/lib/query/hooks";
import { DeleteAnalysisDialog } from "./delete-analysis-dialog";
import { StatusBadge } from "./status-badge";

/** Title, dataset and status of an analysis, with the actions to cancel or delete it. */
export function AnalysisHeader({
  analysis,
  status,
}: {
  analysis: Analysis;
  status: AnalysisStatus;
}) {
  const router = useRouter();
  const cancel = useCancelAnalysis(analysis.id);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const active = isActiveStatus(status);

  const stop = () =>
    cancel.mutate(undefined, {
      onSuccess: () => toast.success("Cancellation requested"),
      onError: (error) => toast.error(errorMessage(error, "The analysis could not be cancelled.")),
    });

  return (
    <>
      <PageHeader
        back={{ href: "/app/analyses", label: "Analyses" }}
        title={analysis.title}
        description={
          <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <StatusBadge status={status} />
            {analysis.dataset_id ? (
              <Link
                href={`/app/datasets/${analysis.dataset_id}`}
                className="inline-flex items-center gap-1.5 rounded-sm underline-offset-4 hover:text-foreground hover:underline"
              >
                <Database className="size-3.5" aria-hidden="true" />
                {analysis.dataset_name}
              </Link>
            ) : (
              <span className="inline-flex items-center gap-1.5">
                <Database className="size-3.5" aria-hidden="true" />
                {analysis.dataset_name} (deleted)
              </span>
            )}
            {analysis.setup_name ? (
              <span className="inline-flex items-center gap-1.5">
                <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                <span className="sr-only">Set-up:</span>
                {analysis.setup_name}
              </span>
            ) : null}
            <span>Started {formatDateTime(analysis.created_at)}</span>
          </span>
        }
        actions={
          <>
            {active ? (
              <Button variant="outline" size="sm" onClick={stop} loading={cancel.isPending}>
                {cancel.isPending ? null : <Square aria-hidden="true" />}
                Cancel analysis
              </Button>
            ) : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon-sm" aria-label="More actions">
                  <MoreHorizontal aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  destructive
                  disabled={active}
                  onSelect={() => setConfirmDelete(true)}
                >
                  <Trash2 aria-hidden="true" />
                  {active ? "Cancel before deleting" : "Delete analysis"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />
      <DeleteAnalysisDialog
        analysisId={confirmDelete ? analysis.id : null}
        subject="The conversation"
        onClose={() => setConfirmDelete(false)}
        onDeleted={() => router.push("/app/analyses")}
      />
    </>
  );
}
