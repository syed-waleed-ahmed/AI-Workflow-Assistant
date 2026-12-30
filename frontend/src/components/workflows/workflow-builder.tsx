"use client";

import { ResourceError } from "@/components/common/resource-error";
import { RouteFallback } from "@/components/common/route-fallback";
import { isMissing } from "@/lib/api/client";
import { useWorkflow } from "@/lib/query/workflow-hooks";
import { Builder } from "./builder/builder";

/** Loads a workflow and opens it in the builder. */
export function WorkflowBuilder({ id }: { id: string }) {
  const workflow = useWorkflow(id);
  if (workflow.isPending) return <RouteFallback label="Loading the workflow" />;
  if (workflow.isLoadingError || isMissing(workflow.error)) {
    const back = { href: "/app/workflows", label: "Back to workflows" };
    return <ResourceError query={workflow} noun="workflow" back={back} />;
  }
  // The draft of one workflow never carries over to another one.
  return <Builder key={workflow.data.id} workflow={workflow.data} />;
}
