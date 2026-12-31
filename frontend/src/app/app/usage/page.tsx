import type { Metadata } from "next";
import { Suspense } from "react";
import { RouteFallback } from "@/components/common/route-fallback";
import { AppPage } from "@/components/layout/app-page";
import { UsageView } from "@/components/usage/usage-view";

export const metadata: Metadata = { title: "Usage" };

/** The period is named in the query string, which is only known at request time. */
export default function UsagePage() {
  return (
    <Suspense fallback={<RouteFallback label="Loading usage" />}>
      <AppPage label="Loading usage">
        <UsageView />
      </AppPage>
    </Suspense>
  );
}
