import type { Metadata } from "next";
import { Suspense } from "react";
import { RegisterForm } from "@/components/auth/register-form";
import { firstValue, type SearchParams } from "@/lib/search-params";

export const metadata: Metadata = { title: "Create an account" };

/** Reads the query string at request time; everything around it is prerendered. */
async function RegisterFormWithParams({ searchParams }: { searchParams: SearchParams }) {
  const { next } = await searchParams;
  return <RegisterForm nextPath={firstValue(next)} />;
}

export default function RegisterPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <div className="w-full max-w-sm rounded-lg border border-border bg-card p-6 sm:p-7">
      <div className="mb-6 space-y-1">
        <h1 className="text-xl font-semibold tracking-tight">Create an account</h1>
        <p className="text-sm text-muted-foreground">
          Free to use, with daily limits. Your datasets stay private to your account.
        </p>
      </div>
      <Suspense fallback={<RegisterForm />}>
        <RegisterFormWithParams searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
