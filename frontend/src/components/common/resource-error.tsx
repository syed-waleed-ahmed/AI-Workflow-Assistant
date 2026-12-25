import type { UseQueryResult } from "@tanstack/react-query";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/client";
import { PageContainer } from "./page-header";
import { ErrorState } from "./states";

interface ResourceErrorProps {
  query: UseQueryResult<unknown>;
  /** What the page shows: "analysis", "dataset" or "report". */
  noun: string;
  /** The list to go back to. */
  back: { href: string; label: string };
}

/** The page of one resource when it could not be loaded. A missing one is not worth a retry. */
export function ResourceError({ query, noun, back }: ResourceErrorProps) {
  const missing = query.error instanceof ApiError && query.error.status === 404;
  const name = noun.charAt(0).toUpperCase() + noun.slice(1);
  return (
    <PageContainer>
      <ErrorState
        error={query.error}
        title={missing ? `${name} not found` : `The ${noun} could not be loaded`}
        onRetry={missing ? undefined : () => void query.refetch()}
        retrying={query.isFetching}
        action={
          <Button variant="outline" size="sm" asChild>
            <Link href={back.href}>{back.label}</Link>
          </Button>
        }
      />
    </PageContainer>
  );
}
