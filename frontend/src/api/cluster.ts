import { request } from './client'

/** Whether changes to a context are refused, and since when they are allowed for a while. */
export interface ProtectionInfo {
    protected: boolean
    /** Who decided it: the rule for production names, or the user. `null` when the context is not protected. */
    protectedBy: 'default' | 'user' | null
    /** RFC 3339. Present while a protected context is unlocked. */
    unlockedUntil?: string
}

export interface ContextInfo extends ProtectionInfo {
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
    /** Why the user's own list of protected contexts is not in effect, when it could not be used. */
    protectionError?: string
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

/** What a change to a context did to the connection Bridge is using. */
export interface ConnectionResult {
    /**
     * `reconnected`: the context is the active one and its connection was rebuilt. `unchanged`: another
     * context is active, so nothing had to be. `failed`: it could not be rebuilt; the previous connection is still used.
     */
    connection: 'reconnected' | 'unchanged' | 'failed'
    /** Why, when `connection` is `failed`. */
    reconnectError?: string
}

/** Rebuilds the connection to `contextName` if that is the active context. Never changes which one is active. */
export function reloadContext(contextName: string): Promise<ConnectionResult> {
    return request('/contexts/reload', {
        method: 'POST',
        body: { contextName },
        skipContext: true,
        fallback: `Couldn't reconnect to ${contextName}.`,
    })
}

export interface ContextProtectionResponse extends ProtectionInfo {
    contextName: string
}

/** Allows changes to a protected context for 1 to 60 minutes. */
export function unlockContext(contextName: string, minutes: number): Promise<ContextProtectionResponse> {
    return request('/contexts/unlock', {
        method: 'POST',
        body: { contextName, minutes },
        skipContext: true,
        fallback: `Couldn't unlock ${contextName}.`,
    })
}

export function lockContext(contextName: string): Promise<ContextProtectionResponse> {
    return request('/contexts/lock', {
        method: 'POST',
        body: { contextName },
        skipContext: true,
        fallback: `Couldn't lock ${contextName}.`,
    })
}

/** Stores the user's decision about a context; `null` goes back to the rule for production names. */
export function setContextProtection(contextName: string, isProtected: boolean | null): Promise<ContextProtectionResponse> {
    return request('/contexts/protection', {
        method: 'PUT',
        body: { contextName, protected: isProtected },
        skipContext: true,
        fallback: `Couldn't change the protection of ${contextName}.`,
    })
}

export function fetchDashboardStats(signal?: AbortSignal): Promise<DashboardStats> {
    return request('/dashboard/stats', { signal, fallback: "Couldn't load cluster health." })
}
