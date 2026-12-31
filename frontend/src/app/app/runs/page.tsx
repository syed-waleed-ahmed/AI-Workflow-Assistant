import type { Metadata } from "next";
import { Suspense } from "react";
import { RouteFallback } from "@/components/common/route-fallback";
import { AppPage } from "@/components/layout/app-page";
import { RunsView } from "@/components/runs/runs-view";
import { WorkflowsOnly } from "@/components/workflows/workflows-only";

export const metadata: Metadata = { title: "Runs" };

/** The filters are named in the query string, which is only known at request time. */
export default function RunsPage() {
  return (
    <Suspense fallback={<RouteFallback label="Loading runs" />}>
      <AppPage label="Loading runs">
        <WorkflowsOnly>
          <RunsView />
        </WorkflowsOnly>
      </AppPage>
    </Suspense>
  );
}
