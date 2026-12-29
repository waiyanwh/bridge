import { request } from './client'

export interface ContextInfo {
    name: string
    cluster: string
    user: string
    namespace: string
    isCurrent: boolean
}

export interface ContextsResponse {
    contexts: ContextInfo[]
    currentContext: string
    currentCluster: string
    currentServer: string
    count?: number
}

export interface SwitchContextResponse {
    message: string
    currentContext: string
    currentCluster: string
    currentServer: string
}

export interface ClusterHealth {
    /** `Healthy`, `Degraded`, or `Unknown` when nodes could not be listed. */
    status: string
    totalNodes: number
    readyNodes: number
    notReady: number
}

export interface AccessStats {
    activeUsers: number
    expiringSoon: number
    permanent: number
}

export interface ResourceUsage {
    usage: string
    capacity: string
    percentage: number
}

export interface DashboardStats {
    clusterHealth: ClusterHealth
    namespaceCount: number
    accessStats: AccessStats
    /** Usage and capacity of the nodes that report metrics, which may not be all of them: see `nodesWithMetrics`. */
    cpu?: ResourceUsage
    memory?: ResourceUsage
    nodesWithMetrics: number
    /** Kinds that could not be listed: `nodes`, `namespaces` or `accessGrants`. Their counts are 0 but unknown. */
    unavailable: string[]
    /** The part of `unavailable` the user has no permission to list. */
    forbidden: string[]
}

export function fetchContexts(signal?: AbortSignal): Promise<ContextsResponse> {
    return request('/contexts', { signal, skipContext: true, fallback: "Couldn't load Kubernetes contexts." })
}

export function switchContext(contextName: string): Promise<SwitchContextResponse> {
    return request('/contexts/switch', {
        method: 'POST',
        body: { contextName },
        skipContext: true,
        fallback: `Couldn't switch to ${contextName}.`,
    })
}

export function fetchDashboardStats(signal?: AbortSignal): Promise<DashboardStats> {
    return request('/dashboard/stats', { signal, fallback: "Couldn't load cluster health." })
}
