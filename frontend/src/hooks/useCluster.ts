import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
    fetchDashboardStats,
    fetchSystemInfo,
    setActiveContext,
    switchContext,
    type ContextsResponse,
    type DashboardStats,
    type SwitchContextResponse,
    type SystemInfo,
} from '@/api'
import { CLUSTER_SCOPE, CONTEXTS_KEY, contextsQueryOptions } from '@/context/ClusterContext'
import { useClusterQuery } from './useClusterQuery'

export type { ContextInfo, ContextsResponse, ClusterHealth, AccessStats, ResourceUsage, DashboardStats } from '@/api'

export type ConnectionState = 'checking' | 'connected' | 'degraded' | 'disconnected'

export function deriveConnectionState(
    isPending: boolean,
    isError: boolean,
    stats?: DashboardStats,
): ConnectionState {
    if (isPending) return 'checking'
    if (isError || !stats) return 'disconnected'
    return stats.clusterHealth.status.toLowerCase() === 'degraded' ? 'degraded' : 'connected'
}

export function useContexts() {
    return useQuery(contextsQueryOptions)
}

export function useDashboardStats() {
    return useClusterQuery<DashboardStats>({
        queryKey: ['dashboard-stats'],
        queryFn: fetchDashboardStats,
    })
}

export function useSwitchContext() {
    const queryClient = useQueryClient()
    return useMutation<SwitchContextResponse, Error, string>({
        mutationFn: switchContext,
        onMutate: async () => {
            // Answers still in flight belong to the cluster we are leaving.
            await queryClient.cancelQueries({ queryKey: [CLUSTER_SCOPE] })
        },
        onSuccess: (result) => {
            setActiveContext(result.currentContext)
            queryClient.setQueryData<ContextsResponse>(CONTEXTS_KEY, (previous) => previous && {
                ...previous,
                currentContext: result.currentContext,
                currentCluster: result.currentCluster,
                currentServer: result.currentServer,
                contexts: previous.contexts.map((context) => ({
                    ...context,
                    isCurrent: context.name === result.currentContext,
                })),
            })
        },
        onSettled: () => queryClient.invalidateQueries({ queryKey: CONTEXTS_KEY }),
    })
}

/** Version and shell information. Stays undefined against a Bridge build that predates the endpoint. */
export function useSystemInfo() {
    return useQuery<SystemInfo, Error>({
        queryKey: ['system', 'info'],
        queryFn: ({ signal }) => fetchSystemInfo(signal),
        staleTime: Infinity,
        retry: false,
        refetchOnWindowFocus: false,
    })
}
