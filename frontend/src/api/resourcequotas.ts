import { request, seg } from './client'

/** One limit of a ResourceQuota and how much of it is used. */
export interface QuotaResource {
    /** The key in the quota, e.g. `requests.cpu`. */
    name: string
    group: 'compute' | 'storage' | 'objects'
    /** What `hardValue` and `usedValue` count; `cpu` is in millicores. */
    unit: 'cpu' | 'bytes' | 'count'
    /** Kubernetes quantity, e.g. `20Gi`. */
    hard: string
    /** `''` while the cluster has not counted the usage yet. */
    used: string
    hardValue: number
    usedValue: number
    /** 0 for a limit of 0. */
    percent: number
}

/**
 * One ResourceQuota. `resources` holds every limit; the other fields are a summary of plain `cpu`,
 * `memory` and `pods`, with `''` and 0 for what the quota does not limit.
 */
export interface ResourceQuotaInfo {
    name: string
    namespace: string
    hardCPU: string
    hardMemory: string
    hardPods: string
    usedCPU: string
    usedMemory: string
    usedPods: string
    cpuUsagePercent: number
    memoryUsagePercent: number
    podsUsagePercent: number
    resources: QuotaResource[]
}

export interface ResourceQuotasResponse {
    quotas: ResourceQuotaInfo[]
}

export function fetchResourceQuotas(namespace: string, signal?: AbortSignal): Promise<ResourceQuotasResponse> {
    return request(`/resourcequotas/${seg(namespace)}`, { signal, fallback: "Couldn't load resource quotas." })
}
