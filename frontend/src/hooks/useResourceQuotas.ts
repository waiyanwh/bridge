import { fetchResourceQuotas, type ResourceQuotasResponse } from '@/api'
import { useClusterQuery } from './useClusterQuery'

export function useResourceQuotas(namespace: string) {
    return useClusterQuery<ResourceQuotasResponse>({
        queryKey: ['resourcequotas', namespace],
        queryFn: (signal) => fetchResourceQuotas(namespace, signal),
        enabled: Boolean(namespace),
    })
}
