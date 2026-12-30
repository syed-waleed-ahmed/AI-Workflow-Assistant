"use client";

import { Workflow } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { PageContainer } from "@/components/common/page-header";
import { RouteFallback } from "@/components/common/route-fallback";
import { EmptyState } from "@/components/common/states";
import { Button } from "@/components/ui/button";
import { useMe } from "@/lib/query/hooks";

/** For pages that need workflows. A server without them says so, instead of an error. */
export function WorkflowsOnly({ children }: { children: ReactNode }) {
  const me = useMe();
  if (me.isPending) return <RouteFallback label="Loading" />;
  if (me.data && !me.data.workflows_enabled) {
    return (
      <PageContainer>
        <EmptyState
          icon={Workflow}
          title="Workflows are not available here"
          description="They are switched off on this server. Your datasets, analyses and reports work as usual."
          action={
            <Button variant="outline" size="sm" asChild>
              <Link href="/app">Back to the dashboard</Link>
            </Button>
          }
        />
      </PageContainer>
    );
  }
  return children;
}
