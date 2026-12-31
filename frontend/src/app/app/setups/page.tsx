import type { Metadata } from "next";
import { AppPage } from "@/components/layout/app-page";
import { SetupsView } from "@/components/setups/setups-view";

export const metadata: Metadata = { title: "Set-ups" };

export default function SetupsPage() {
  return (
    <AppPage label="Loading set-ups">
      <SetupsView />
    </AppPage>
  );
}
