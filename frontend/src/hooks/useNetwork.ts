import {
    fetchIngresses,
    fetchNetworkPolicies,
    fetchServices,
    type IngressesResponse,
    type NetworkPoliciesResponse,
    type ServicesResponse,
} from '@/api'
import { useClusterQuery } from './useClusterQuery'

export function useServices(namespace: string) {
    return useClusterQuery<ServicesResponse>({
        queryKey: ['services', namespace],
        queryFn: (signal) => fetchServices(namespace, signal),
    })
}

export function useIngresses(namespace: string) {
    return useClusterQuery<IngressesResponse>({
        queryKey: ['ingresses', namespace],
        queryFn: (signal) => fetchIngresses(namespace, signal),
    })
}

export function useNetworkPolicies(namespace: string) {
    return useClusterQuery<NetworkPoliciesResponse>({
        queryKey: ['networkpolicies', namespace],
        queryFn: (signal) => fetchNetworkPolicies(namespace, signal),
    })
}
