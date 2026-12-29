import { request } from './client'

export type TopologyNodeType = 'ingress' | 'service' | 'deployment' | 'pod'

export interface TopologyNode {
    id: string
    type: TopologyNodeType | string
    position: { x: number; y: number }
    data: Record<string, unknown>
}

export interface TopologyEdge {
    id: string
    source: string
    target: string
    type?: string
    animated?: boolean
}

export interface TopologyData {
    nodes: TopologyNode[]
    edges: TopologyEdge[]
    /** Kinds that could not be listed: `ingresses`, `services`, `deployments`, `pods` or `replicaSets`. */
    unavailable: string[]
    /** The part of `unavailable` the user has no permission to list. */
    forbidden: string[]
}

/** Topology is always scoped to one namespace; the backend has no all-namespaces view. */
export function fetchTopology(namespace: string, signal?: AbortSignal): Promise<TopologyData> {
    return request('/bridge/topology', { query: { namespace }, signal, fallback: "Couldn't load the topology." })
}
