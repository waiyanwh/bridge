import { request, seg } from './client'

export interface CRDResource {
    kind: string
    name: string
    version: string
    namespaced: boolean
}

export interface CRDGroup {
    group: string
    resources: CRDResource[]
}

export interface PrinterColumn {
    name: string
    type: string
    jsonPath: string
    description?: string
    priority?: number
}

export interface CustomResourcesResponse {
    columns: PrinterColumn[]
    items: Record<string, unknown>[]
    namespace?: string
    count: number
}

export function fetchCRDGroups(signal?: AbortSignal): Promise<CRDGroup[]> {
    return request('/crds', { signal, fallback: "Couldn't load custom resource definitions." })
}

/** Omit `namespace` to list across all namespaces (or for cluster-scoped resources). */
export function fetchCustomResources(
    group: string,
    version: string,
    resource: string,
    namespace?: string,
    signal?: AbortSignal,
): Promise<CustomResourcesResponse> {
    return request(`/custom/${seg(group)}/${seg(version)}/${seg(resource)}`, {
        query: { namespace: namespace || undefined },
        signal,
        fallback: "Couldn't load custom resources.",
    })
}
