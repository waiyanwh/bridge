import { fetchCRDGroups, fetchCustomResources, type CRDGroup, type CustomResourcesResponse } from '@/api'
import { useClusterQuery } from './useClusterQuery'

export function useCRDGroups() {
    return useClusterQuery<CRDGroup[]>({
        queryKey: ['crds'],
        queryFn: fetchCRDGroups,
        // Definitions change rarely; a manual refresh is enough.
        staleTime: 5 * 60_000,
        poll: false,
    })
}

/** Omit `namespace` to list across all namespaces (or for cluster-scoped resources). */
export function useCustomResources(
    group: string,
    version: string,
    resource: string,
    namespace?: string,
    options: { enabled?: boolean } = {},
) {
    return useClusterQuery<CustomResourcesResponse>({
        queryKey: ['custom-resources', group, version, resource, namespace ?? ''],
        queryFn: (signal) => fetchCustomResources(group, version, resource, namespace, signal),
        enabled: (options.enabled ?? true) && Boolean(group) && Boolean(version) && Boolean(resource),
    })
}
