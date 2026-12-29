import { applyResourceYAML, fetchResourceYAML, type ResourceYAML } from '@/api'
import { useClusterMutation, useClusterQuery } from './useClusterQuery'

export interface YamlTarget {
    resourceType: string
    namespace: string
    name: string
    group?: string
    version?: string
}

/**
 * Manifest for the editor. Never refetched behind the user's back (that would discard their edits)
 * and never kept after the editor closes: the resourceVersion in it must be the one the edits started from,
 * or the backend answers CONFLICT.
 */
export function useResourceYaml(target: YamlTarget, enabled: boolean) {
    const { resourceType, namespace, name, group, version } = target
    return useClusterQuery<ResourceYAML>({
        queryKey: ['yaml', resourceType, namespace, name, group ?? '', version ?? ''],
        queryFn: (signal) => fetchResourceYAML(resourceType, namespace, name, group, version, signal),
        enabled: enabled && Boolean(name),
        staleTime: Infinity,
        gcTime: 0,
        poll: false,
        refetchOnWindowFocus: false,
    })
}

export function useApplyResourceYaml() {
    return useClusterMutation<{ message: string; name: string }, YamlTarget & { yaml: string }>({
        mutationFn: ({ resourceType, namespace, name, yaml, group, version }) =>
            applyResourceYAML(resourceType, namespace, name, yaml, group, version),
        // An applied manifest can change any list or detail view.
        invalidates: [[]],
    })
}
