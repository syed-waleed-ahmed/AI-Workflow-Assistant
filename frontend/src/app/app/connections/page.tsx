import type { Metadata } from "next";
import { ConnectionsView } from "@/components/connections/connections-view";
import { AppPage } from "@/components/layout/app-page";
import { WorkflowsOnly } from "@/components/workflows/workflows-only";

export const metadata: Metadata = { title: "Connections" };

export default function ConnectionsPage() {
  return (
    <AppPage label="Loading connections">
      <WorkflowsOnly>
        <ConnectionsView />
      </WorkflowsOnly>
    </AppPage>
  );
}
