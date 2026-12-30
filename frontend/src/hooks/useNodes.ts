import { fetchNodes, type NodesResponse } from '@/api'
import { useClusterQuery } from './useClusterQuery'

export function useNodes() {
    return useClusterQuery<NodesResponse>({ queryKey: ['nodes'], queryFn: fetchNodes })
}
