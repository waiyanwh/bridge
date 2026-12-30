import { fetchTopology, type TopologyData } from '@/api'
import { useClusterQuery } from './useClusterQuery'

/** Topology needs one concrete namespace; pass `enabled: false` while "all namespaces" is selected. */
export function useTopology(namespace: string, enabled: boolean = true) {
    return useClusterQuery<TopologyData>({
        queryKey: ['topology', namespace],
        queryFn: (signal) => fetchTopology(namespace, signal),
        enabled: enabled && Boolean(namespace),
    })
}
