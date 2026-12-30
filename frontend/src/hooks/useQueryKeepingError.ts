import { useQuery, useQueryClient, type Query, type QueryKey, type UseQueryOptions, type UseQueryResult } from '@tanstack/react-query'

export type KeptQueryResult<TData> = UseQueryResult<TData, Error> & {
    /** True while a query that has failed and has nothing to show is being asked again. */
    isRetrying: boolean
}

/**
 * The last failure of each query that has no data. Kept with the query rather than in the
 * component, so a page or tab opened in the middle of a retry shows the error as well.
 */
const lastErrors = new WeakMap<object, Error>()

/**
 * `useQuery` whose error stays until there is an answer.
 *
 * TanStack Query puts a query without data back to `pending` each time it is fetched again. With
 * polling, everything that failed to load would then swap its error for a skeleton and back at
 * every interval. Here a query that has failed once reports that error until it succeeds; only
 * `isFetching` and `isRetrying` tell that another attempt is running.
 */
export function useQueryKeepingError<TQueryFnData, TData = TQueryFnData, TKey extends QueryKey = QueryKey>(
    options: UseQueryOptions<TQueryFnData, Error, TData, TKey>,
): KeptQueryResult<TData> {
    const cache = useQueryClient().getQueryCache()
    const result = useQuery(options)
    const query = cache.find({ queryKey: options.queryKey, exact: true }) as Query | undefined

    // Safe while rendering: it only copies what the query already holds.
    if (query && result.isLoadingError) lastErrors.set(query, result.error)

    // The count is back at zero after a reset, when an old error means nothing any more.
    const kept = query && result.isPending && result.isFetching && result.errorUpdateCount > 0
        ? lastErrors.get(query)
        : undefined

    const overrides: Record<PropertyKey, unknown> = kept
        ? { status: 'error', error: kept, isError: true, isLoadingError: true, isPending: false, isLoading: false, isInitialLoading: false, isRetrying: true }
        : { isRetrying: false }

    // A proxy, not a copy: reading every property here would make TanStack Query re-render the
    // component for changes it never looks at.
    return new Proxy(result, {
        get: (target, key) => (key in overrides ? overrides[key] : Reflect.get(target, key)),
        has: (target, key) => key in overrides || key in target,
    }) as KeptQueryResult<TData>
}
