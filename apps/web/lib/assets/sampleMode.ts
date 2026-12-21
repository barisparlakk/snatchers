export type PageSearchParams = Readonly<Record<string, string | string[] | undefined>>;

/** Fixtures are shown only for exactly `?mock=1`. */
export function isSampleRequested(searchParams: PageSearchParams): boolean {
  return searchParams.mock === "1";
}
