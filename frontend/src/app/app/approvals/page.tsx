import type { Metadata } from "next";
import { ApprovalsView } from "@/components/approvals/approvals-view";
import { AppPage } from "@/components/layout/app-page";
import { WorkflowsOnly } from "@/components/workflows/workflows-only";

export const metadata: Metadata = { title: "Approvals" };

export default function ApprovalsPage() {
  return (
    <AppPage label="Loading approvals">
      <WorkflowsOnly>
        <ApprovalsView />
      </WorkflowsOnly>
    </AppPage>
  );
}
