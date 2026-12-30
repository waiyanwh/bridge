import {
    fetchClusterRoleBindings,
    fetchClusterRoles,
    fetchRoleBindings,
    fetchRoles,
    fetchServiceAccounts,
    type ClusterRoleBindingsResponse,
    type ClusterRolesResponse,
    type RoleBindingsResponse,
    type RolesResponse,
    type ServiceAccountsResponse,
} from '@/api'
import { useClusterQuery } from './useClusterQuery'

interface RBACQueryOptions {
    /** `false` keeps the request from running, e.g. while the sheet that needs it is closed. */
    enabled?: boolean
}

export function useServiceAccounts(namespace: string, options: RBACQueryOptions = {}) {
    return useClusterQuery<ServiceAccountsResponse>({
        queryKey: ['serviceaccounts', namespace],
        queryFn: (signal) => fetchServiceAccounts(namespace, signal),
        enabled: options.enabled,
    })
}

export function useRoles(namespace: string, options: RBACQueryOptions = {}) {
    return useClusterQuery<RolesResponse>({
        queryKey: ['roles', namespace],
        queryFn: (signal) => fetchRoles(namespace, signal),
        enabled: options.enabled,
    })
}

export function useRoleBindings(namespace: string, options: RBACQueryOptions = {}) {
    return useClusterQuery<RoleBindingsResponse>({
        queryKey: ['rolebindings', namespace],
        queryFn: (signal) => fetchRoleBindings(namespace, signal),
        enabled: options.enabled,
    })
}

export function useClusterRoles(options: RBACQueryOptions = {}) {
    return useClusterQuery<ClusterRolesResponse>({
        queryKey: ['clusterroles'],
        queryFn: fetchClusterRoles,
        enabled: options.enabled,
    })
}

export function useClusterRoleBindings(options: RBACQueryOptions = {}) {
    return useClusterQuery<ClusterRoleBindingsResponse>({
        queryKey: ['clusterrolebindings'],
        queryFn: fetchClusterRoleBindings,
        enabled: options.enabled,
    })
}
