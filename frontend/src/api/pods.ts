import type { NodeInfo, PodDetail, PodsResponse } from '@/types'
import { request, seg, wsUrl } from './client'

export interface NamespacesResponse {
    namespaces: string[]
    count: number
}

export function fetchNamespaces(signal?: AbortSignal): Promise<NamespacesResponse> {
    return request('/namespaces', { signal, fallback: "Couldn't load namespaces." })
}

/** `namespace` of `''` lists pods in every namespace. */
export function fetchPods(namespace: string = 'default', signal?: AbortSignal): Promise<PodsResponse> {
    return request('/pods', { query: { namespace }, signal, fallback: "Couldn't load pods." })
}

export function fetchPodDetail(namespace: string, name: string, signal?: AbortSignal): Promise<PodDetail> {
    return request(`/pods/${seg(namespace)}/${seg(name)}`, { signal, fallback: "Couldn't load this pod." })
}

export function getPodLogsWebSocketUrl(namespace: string, name: string, container?: string): string {
    return wsUrl(`/pods/${seg(namespace)}/${seg(name)}/logs`, { container: container || undefined })
}

export interface AggregatedLogsTarget {
    namespace: string
    /** Label selector, e.g. `app=frontend`. */
    selector?: string
    /** Workload kind (`deployment`, `statefulset`, `daemonset`). Used together with `name`. */
    type?: string
    name?: string
}

export function getAggregatedLogsWebSocketUrl(target: AggregatedLogsTarget): string {
    return wsUrl('/logs/stream', {
        selector: target.selector || undefined,
        namespace: target.namespace,
        type: target.type || undefined,
        name: target.name || undefined,
    })
}

export function getPodExecWebSocketUrl(namespace: string, pod: string, container?: string, command?: string): string {
    return wsUrl('/exec', { namespace, pod, container: container || undefined, command: command || undefined })
}

export interface NodesResponse {
    nodes: NodeInfo[]
    count: number
    /** False when pods could not be listed: the nodes then have no `podCount`. */
    podCountsAvailable: boolean
    /** False when the metrics API reported none of the nodes: they then have no usage. */
    metricsAvailable: boolean
}

export function fetchNodes(signal?: AbortSignal): Promise<NodesResponse> {
    return request('/nodes', { signal, fallback: "Couldn't load nodes." })
}
