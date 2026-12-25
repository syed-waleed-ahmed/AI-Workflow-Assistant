import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginForm } from "@/components/auth/login-form";
import { firstValue, type SearchParams } from "@/lib/search-params";

export const metadata: Metadata = { title: "Sign in" };

/** Reads the query string at request time; everything around it is prerendered. */
async function LoginFormWithParams({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  return <LoginForm nextPath={firstValue(params.next)} expired={params.expired !== undefined} />;
}

export default function LoginPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="w-full max-w-sm rounded-lg border border-border bg-card p-6 sm:p-7">
      <div className="mb-6 space-y-1">
        <h1 className="text-xl font-semibold tracking-tight">Sign in</h1>
        <p className="text-sm text-muted-foreground">Continue to your datasets and reports.</p>
      </div>
      <Suspense fallback={<LoginForm />}>
        <LoginFormWithParams searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
