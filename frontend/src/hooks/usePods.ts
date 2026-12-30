import { fetchPodDetail, fetchPods } from '@/api'
import type { PodDetail, PodsResponse } from '@/types'
import { useClusterQuery } from './useClusterQuery'

/** `namespace` of `''` lists pods in every namespace. */
export function usePods(namespace: string, options: { enabled?: boolean } = {}) {
    return useClusterQuery<PodsResponse>({
        queryKey: ['pods', namespace],
        queryFn: (signal) => fetchPods(namespace, signal),
        enabled: options.enabled,
    })
}

export function usePodDetail(namespace: string, name: string, enabled: boolean = true) {
    return useClusterQuery<PodDetail>({
        queryKey: ['pods', 'detail', namespace, name],
        queryFn: (signal) => fetchPodDetail(namespace, name, signal),
        enabled: enabled && Boolean(namespace) && Boolean(name),
    })
}
