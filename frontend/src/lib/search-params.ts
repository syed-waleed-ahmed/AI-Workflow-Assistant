/** The query string of a page as Next.js passes it: a repeated parameter arrives as a list. */
export type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** The value of a query parameter, or the first one when it is repeated. */
export function firstValue(value: string | string[] | undefined): string | null {
  return (Array.isArray(value) ? value[0] : value) ?? null;
}
