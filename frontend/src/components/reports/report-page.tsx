"use client";

import { MessagesSquare, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/common/confirm-dialog";
import { BackLink } from "@/components/common/links";
import { PageContainer } from "@/components/common/page-header";
import { ResourceError } from "@/components/common/resource-error";
import { Button } from "@/components/ui/button";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import { errorMessage, isMissing } from "@/lib/api/client";
import { downloadReportExport } from "@/lib/api/download";
import { useDeleteReport, useReport } from "@/lib/query/hooks";
import { ReportExportMenu } from "./report-export-menu";
import { ReportView } from "./report-view";

/** A stored report on its own page, with exports and print-friendly output. */
export function ReportPage({ reportId }: { reportId: string }) {
  const router = useRouter();
  const report = useReport(reportId);
  const remove = useDeleteReport();
  const [deleteOpen, setDeleteOpen] = useState(false);

  if (report.isPending) {
    return (
      <PageContainer>
        <LoadingRegion label="Loading the report" className="space-y-5">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-24 w-full" />
          <div className="grid gap-3 sm:grid-cols-3">
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
            <Skeleton className="h-24" />
          </div>
          <Skeleton className="h-64 w-full" />
        </LoadingRegion>
      </PageContainer>
    );
  }

  if (report.isLoadingError || isMissing(report.error)) {
    return (
      <ResourceError
        query={report}
        noun="report"
        back={{ href: "/app/analyses", label: "Back to analyses" }}
      />
    );
  }

  const data = report.data;
  const conversation = `/app/analyses/${data.analysis_id}`;
  return (
    <PageContainer>
      <BackLink href={conversation}>Back to the analysis</BackLink>

      <ReportView
        report={data.content}
        headingLevel={1}
        onDownloadTable={(evidenceId) => downloadReportExport(data.id, "csv", evidenceId)}
        actions={
          <>
            <Button variant="outline" size="sm" asChild>
              <Link href={conversation}>
                <MessagesSquare aria-hidden="true" />
                Conversation
              </Link>
            </Button>
            <ReportExportMenu reportId={data.id} allowPrint />
            <Button
              variant="destructive-outline"
              size="icon-sm"
              aria-label="Delete report"
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </>
        }
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title="Delete this report?"
        description="The report will be permanently deleted. The dataset is kept."
        confirmLabel="Delete report"
        pending={remove.isPending}
        onConfirm={() =>
          remove.mutate(data.id, {
            onSuccess: () => {
              toast.success("Report deleted");
              router.push(conversation);
            },
            onError: (error) => {
              toast.error(errorMessage(error, "The report could not be deleted."));
              setDeleteOpen(false);
            },
          })
        }
      />
    </PageContainer>
  );
}
