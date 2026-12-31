"use client";

import { Suspense, use } from "react";
import { RouteFallback } from "@/components/common/route-fallback";
import { AppPage } from "@/components/layout/app-page";
import { WorkflowBuilder } from "@/components/workflows/workflow-builder";
import { WorkflowsOnly } from "@/components/workflows/workflows-only";

type Params = Promise<{ id: string }>;

function Resolved({ params }: { params: Params }) {
  const { id } = use(params);
  return (
    <AppPage label="Loading the workflow">
      <WorkflowsOnly>
        <WorkflowBuilder id={id} />
      </WorkflowsOnly>
    </AppPage>
  );
}

export default function Page({ params }: { params: Params }) {
  return (
    <Suspense fallback={<RouteFallback label="Loading the workflow" />}>
      <Resolved params={params} />
    </Suspense>
  );
}
