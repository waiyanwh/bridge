import { useCallback } from 'react'
import { useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query'
import { withContext } from '@/api'
import { clusterKey, useActiveContext } from '@/context/ClusterContext'
import { usePollInterval } from './usePollInterval'
import { useQueryKeepingError, type KeptQueryResult } from './useQueryKeepingError'

export interface ClusterQueryOptions<TData, TSelected = TData> {
    /** Key without the cluster scope; include every input that changes the response. */
    queryKey: readonly unknown[]
    queryFn: (signal: AbortSignal) => Promise<TData>
    enabled?: boolean
    staleTime?: number
    gcTime?: number
    /**
     * `true` (default) follows the auto-refresh interval from Settings, a number sets a fixed
     * interval in milliseconds, `false` fetches once and on demand.
     */
    poll?: boolean | number
    refetchOnWindowFocus?: boolean
    select?: (data: TData) => TSelected
}

/**
 * Query for data that belongs to the connected cluster. The key is scoped by context and the
 * request is pinned to it, so a context switch can never surface another cluster's data.
 * A failed load stays an error while it is retried, see {@link useQueryKeepingError}.
 */
export function useClusterQuery<TData, TSelected = TData>(
    options: ClusterQueryOptions<TData, TSelected>,
): KeptQueryResult<TSelected> {
    const context = useActiveContext()
    const interval = usePollInterval()
    const { poll = true } = options

    return useQueryKeepingError<TData, TSelected>({
        queryKey: clusterKey(context, ...options.queryKey),
        queryFn: ({ signal }) => withContext(context, () => options.queryFn(signal)),
        enabled: Boolean(context) && (options.enabled ?? true),
        staleTime: options.staleTime,
        gcTime: options.gcTime,
        refetchInterval: poll === true ? interval : poll,
        refetchOnWindowFocus: options.refetchOnWindowFocus,
        select: options.select,
    })
}

type KeyList = readonly (readonly unknown[])[]

export interface ClusterMutationOptions<TData, TVariables> {
    mutationFn: (variables: TVariables) => Promise<TData>
    /** Key prefixes (without the cluster scope) to refetch after success. `[[]]` refetches everything from the cluster. */
    invalidates?: KeyList | ((variables: TVariables, data: TData) => KeyList)
    /** How long the result stays in memory after the last consumer unmounts. Use 0 for credentials and secrets. */
    gcTime?: number
}

/** Mutation against the connected cluster. The backend rejects it if Bridge has switched clusters since this view rendered. */
export function useClusterMutation<TData, TVariables = void>(
    options: ClusterMutationOptions<TData, TVariables>,
): UseMutationResult<TData, Error, TVariables> {
    const queryClient = useQueryClient()
    const context = useActiveContext()
    const { mutationFn, invalidates, gcTime } = options

    return useMutation<TData, Error, TVariables>({
        mutationFn: (variables) => withContext(context, () => mutationFn(variables)),
        gcTime,
        onSuccess: (data, variables) => {
            const keys = typeof invalidates === 'function' ? invalidates(variables, data) : invalidates ?? []
            for (const key of keys) {
                void queryClient.invalidateQueries({ queryKey: clusterKey(context, ...key) })
            }
        },
    })
}

/** Returns a function that refetches cluster queries by key prefix, e.g. `invalidate('pods')`. */
export function useClusterInvalidate(): (...key: readonly unknown[]) => Promise<void> {
    const queryClient = useQueryClient()
    const context = useActiveContext()
    return useCallback(
        (...key: readonly unknown[]) => queryClient.invalidateQueries({ queryKey: clusterKey(context, ...key) }),
        [queryClient, context],
    )
}
