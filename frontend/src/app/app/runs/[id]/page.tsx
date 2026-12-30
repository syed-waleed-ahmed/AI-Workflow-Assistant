import type { Metadata } from "next";
import { Suspense } from "react";
import { RouteFallback } from "@/components/common/route-fallback";
import { AppPage } from "@/components/layout/app-page";
import { RunPage } from "@/components/runs/run-page";
import { WorkflowsOnly } from "@/components/workflows/workflows-only";

export const metadata: Metadata = { title: "Run" };

type Params = Promise<{ id: string }>;

/** The id is only known at request time; the shell around it is prerendered. */
async function Resolved({ params }: { params: Params }) {
  const { id } = await params;
  return (
    <AppPage label="Loading the run">
      <WorkflowsOnly>
        <RunPage runId={id} />
      </WorkflowsOnly>
    </AppPage>
  );
}

export default function Page({ params }: { params: Params }) {
  return (
    <Suspense fallback={<RouteFallback label="Loading the run" />}>
      <Resolved params={params} />
    </Suspense>
  );
}
