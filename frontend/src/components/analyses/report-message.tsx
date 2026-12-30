import { FileText } from "lucide-react";
import Link from "next/link";
import { ErrorState } from "@/components/common/states";
import { ReportExportMenu } from "@/components/reports/report-export-menu";
import { ReportView } from "@/components/reports/report-view";
import { Button } from "@/components/ui/button";
import { LoadingRegion, Skeleton } from "@/components/ui/skeleton";
import { downloadReportExport } from "@/lib/api/download";
import { useReport } from "@/lib/query/hooks";

export function ReportSkeleton() {
  return (
    <LoadingRegion label="Loading the report" className="space-y-4">
      <Skeleton className="h-7 w-2/3" />
      <Skeleton className="h-10 w-full" />
      <Skeleton className="h-20 w-full" />
      <div className="grid gap-3 sm:grid-cols-3">
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
      </div>
    </LoadingRegion>
  );
}

/** One assistant answer: fetches the stored report and renders it inline. */
export function ReportMessage({ reportId }: { reportId: string }) {
  const report = useReport(reportId);
  if (report.isPending) return <ReportSkeleton />;
  if (report.isLoadingError) {
    return (
      <ErrorState
        error={report.error}
        title="The report could not be loaded"
        onRetry={() => void report.refetch()}
        retrying={report.isFetching}
      />
    );
  }
  return (
    <ReportView
      report={report.data.content}
      headingLevel={2}
      onDownloadTable={(evidenceId) => downloadReportExport(reportId, "csv", evidenceId)}
      actions={
        <>
          <Button variant="outline" size="sm" asChild>
            <Link href={`/app/reports/${reportId}`}>
              <FileText aria-hidden="true" />
              Open report
            </Link>
          </Button>
          <ReportExportMenu reportId={reportId} />
        </>
      }
    />
  );
}
