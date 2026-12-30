import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { fetchContexts, onContextMismatch, setActiveContext, type ContextInfo, type ContextsResponse } from '@/api'
import { toast } from '@/components/ui/toast'
import { useQueryKeepingError } from '@/hooks/useQueryKeepingError'

/** First element of every query key that holds data from the connected cluster. */
export const CLUSTER_SCOPE = 'k8s'
export const CONTEXTS_KEY = ['contexts'] as const

/** Key for cluster data: scoped by context so one cluster's cache can never be shown for another. */
export function clusterKey(context: string | undefined, ...parts: readonly unknown[]): readonly unknown[] {
    return [CLUSTER_SCOPE, context ?? '', ...parts]
}

export const contextsQueryOptions = {
    queryKey: CONTEXTS_KEY,
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<ContextsResponse> => {
        const data = await fetchContexts(signal)
        setActiveContext(data.currentContext)
        return data
    },
    // Another window (or a second Bridge tab) can switch the backend's context; notice it quickly.
    refetchInterval: 15_000,
    staleTime: 5_000,
} as const

interface ClusterContextValue {
    /** Kubernetes context Bridge is connected to. Undefined until the first answer, or when the kubeconfig has none. */
    context: string | undefined
    contexts: ContextInfo[]
    cluster: string
    server: string
    /** True until Bridge has answered once. */
    isLoading: boolean
    /** Set when Bridge itself cannot be reached or cannot read the kubeconfig. */
    error: Error | null
    /** True while Bridge is being asked again after `error`. */
    isRetrying: boolean
    refetch: () => void
}

const ClusterContext = createContext<ClusterContextValue | undefined>(undefined)

const NO_CONTEXTS: ContextInfo[] = []

export function ClusterProvider({ children }: { children: ReactNode }) {
    const queryClient = useQueryClient()
    const { data, error, isPending, isRetrying, refetch } = useQueryKeepingError(contextsQueryOptions)
    const context = data?.currentContext || undefined

    const checkContext = useCheckContext()

    useEffect(() => {
        onContextMismatch(checkContext)
        return () => onContextMismatch(undefined)
    }, [checkContext])

    const previousContext = useRef<string | undefined>(undefined)
    useEffect(() => {
        if (!context) return
        // The tree is keyed by context, so by now nothing renders the previous cluster's data.
        queryClient.removeQueries({
            predicate: (query) => query.queryKey[0] === CLUSTER_SCOPE && query.queryKey[1] !== context,
        })
        if (previousContext.current && previousContext.current !== context) {
            toast.success('Cluster switched', { id: 'context-switch', description: context })
        }
        previousContext.current = context
    }, [context, queryClient])

    const value = useMemo<ClusterContextValue>(() => ({
        context,
        contexts: data?.contexts ?? NO_CONTEXTS,
        cluster: data?.currentCluster ?? '',
        server: data?.currentServer ?? '',
        isLoading: isPending,
        error: data ? null : error,
        isRetrying,
        refetch: () => { void refetch() },
    }), [context, data, error, isPending, isRetrying, refetch])

    return <ClusterContext.Provider value={value}>{children}</ClusterContext.Provider>
}

/**
 * Asks Bridge right away which context it is connected to. For the first sign that it was switched
 * elsewhere, such as a stream closed for that reason, instead of waiting for the next poll.
 */
export function useCheckContext(): () => void {
    const queryClient = useQueryClient()
    return useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: CONTEXTS_KEY })
    }, [queryClient])
}

export function useCluster(): ClusterContextValue {
    const value = useContext(ClusterContext)
    if (!value) throw new Error('useCluster must be used within a ClusterProvider')
    return value
}

/** The connected context as the kubeconfig and Bridge describe it, or undefined while it is unknown. */
export function useActiveContextInfo(): ContextInfo | undefined {
    const value = useContext(ClusterContext)
    return value?.contexts.find((entry) => entry.name === value.context)
}

/** Name of the connected Kubernetes context, or undefined while it is unknown. */
export function useActiveContext(): string | undefined {
    return useContext(ClusterContext)?.context
}
