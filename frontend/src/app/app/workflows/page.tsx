import type { Metadata } from "next";
import { AppPage } from "@/components/layout/app-page";
import { WorkflowsOnly } from "@/components/workflows/workflows-only";
import { WorkflowsView } from "@/components/workflows/workflows-view";

export const metadata: Metadata = { title: "Workflows" };

export default function WorkflowsPage() {
  return (
    <AppPage label="Loading workflows">
      <WorkflowsOnly>
        <WorkflowsView />
      </WorkflowsOnly>
    </AppPage>
  );
}
