import type { Metadata } from "next";
import { Suspense } from "react";
import { NewAnalysis } from "@/components/analyses/new-analysis";
import { RouteFallback } from "@/components/common/route-fallback";
import { AppPage } from "@/components/layout/app-page";

export const metadata: Metadata = { title: "New analysis" };

/** The dataset is named in the query string, which is only known at request time. */
export default function NewAnalysisPage() {
  return (
    <Suspense fallback={<RouteFallback label="Loading" />}>
      <AppPage label="Loading">
        <NewAnalysis />
      </AppPage>
    </Suspense>
  );
}
