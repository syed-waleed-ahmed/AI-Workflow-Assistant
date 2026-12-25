import type { Metadata } from "next";
import { Suspense } from "react";
import { NewAnalysis } from "@/components/analyses/new-analysis";
import { RouteFallback } from "@/components/common/route-fallback";
import { AppPage } from "@/components/layout/app-page";
import { firstValue, type SearchParams } from "@/lib/search-params";

export const metadata: Metadata = { title: "New analysis" };

/** The preselected dataset comes from the query string, which is only known at request time. */
async function Resolved({ searchParams }: { searchParams: SearchParams }) {
  const { dataset } = await searchParams;
  return (
    <AppPage label="Loading">
      <NewAnalysis initialDatasetId={firstValue(dataset)} />
    </AppPage>
  );
}

export default function NewAnalysisPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<RouteFallback label="Loading" />}>
      <Resolved searchParams={searchParams} />
    </Suspense>
  );
}
