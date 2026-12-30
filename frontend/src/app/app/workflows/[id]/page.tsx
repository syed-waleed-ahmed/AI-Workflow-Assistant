"use client";

import { Suspense, use } from "react";
import { PageContainer, PageHeader } from "@/components/common/page-header";
import { ResourceError } from "@/components/common/resource-error";
import { RouteFallback } from "@/components/common/route-fallback";
import { AppPage } from "@/components/layout/app-page";
import { WorkflowsOnly } from "@/components/workflows/workflows-only";
import { isMissing } from "@/lib/api/client";
import { useWorkflow } from "@/lib/query/workflow-hooks";

type Params = Promise<{ id: string }>;

/* Shows the name of a workflow and what is missing in it, until the builder takes this place. */
function WorkflowDetail({ id }: { id: string }) {
  const workflow = useWorkflow(id);
  if (workflow.isPending) return <RouteFallback label="Loading the workflow" />;
  if (workflow.isLoadingError || isMissing(workflow.error)) {
    const back = { href: "/app/workflows", label: "Back to workflows" };
    return <ResourceError query={workflow} noun="workflow" back={back} />;
  }
  const { name, description, problems } = workflow.data;
  const listed = [...(problems.errors ?? []), ...(problems.warnings ?? [])];
  return (
    <PageContainer>
      <PageHeader
        back={{ href: "/app/workflows", label: "Workflows" }}
        title={name}
        description={description}
      />
      <section aria-labelledby="problems" className="space-y-3">
        <h2 id="problems" className="text-sm font-semibold">
          Problems
        </h2>
        {listed.length > 0 ? (
          <ul className="list-disc space-y-1 pl-5 text-sm leading-6">
            {listed.map((problem, index) => (
              <li key={index} className="wrap-break-word">
                {problem.message}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm leading-6 text-muted-foreground">None.</p>
        )}
      </section>
    </PageContainer>
  );
}

function Resolved({ params }: { params: Params }) {
  const { id } = use(params);
  return (
    <AppPage label="Loading the workflow">
      <WorkflowsOnly>
        <WorkflowDetail id={id} />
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
