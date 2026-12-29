import { request } from './client'

/**
 * One RBAC rule as the list endpoints return it. The backend copies three fields of the
 * Kubernetes rule and leaves out `resourceNames` and `nonResourceURLs`, so:
 * - a rule that is limited to named objects looks unrestricted here, and
 * - a rule about non-resource URLs (`/healthz`, `/metrics`) arrives with `resources` and
 *   `apiGroups` set to `null` (a nil Go slice).
 */
export interface PolicyRule {
    verbs: string[] | null
    resources: string[] | null
    /** `""` is the core API group. */
    apiGroups: string[] | null
}

export interface ServiceAccountInfo {
    name: string
    namespace: string
    /** How many secrets the account references. Their names are not part of the list response. */
    secretsCount: number
    age: string
}

export interface RoleInfo {
    name: string
    namespace: string
    rules: PolicyRule[]
    age: string
}

export interface ClusterRoleInfo {
    name: string
    rules: PolicyRule[]
    age: string
}

export interface RoleBindingInfo {
    name: string
    namespace: string
    /** Name of the role the binding refers to. */
    roleRef: string
    /** `Role` or `ClusterRole`. */
    roleKind: string
    /** One `Kind:Name` string per subject, e.g. `ServiceAccount:builder`. The subject's namespace is not included. */
    subjects: string[]
    age: string
}

export interface ClusterRoleBindingInfo {
    name: string
    roleRef: string
    roleKind: string
    /** One `Kind:Name` string per subject. The subject's namespace is not included. */
    subjects: string[]
    age: string
}

export interface ServiceAccountsResponse {
    serviceAccounts: ServiceAccountInfo[]
    namespace: string
    count: number
}

export interface RolesResponse {
    roles: RoleInfo[]
    namespace: string
    count: number
}

export interface ClusterRolesResponse {
    clusterRoles: ClusterRoleInfo[]
    count: number
}

export interface RoleBindingsResponse {
    roleBindings: RoleBindingInfo[]
    namespace: string
    count: number
}

export interface ClusterRoleBindingsResponse {
    clusterRoleBindings: ClusterRoleBindingInfo[]
    count: number
}

export function fetchServiceAccounts(namespace: string = 'default', signal?: AbortSignal): Promise<ServiceAccountsResponse> {
    return request('/serviceaccounts', { query: { namespace }, signal, fallback: "Couldn't load service accounts." })
}

export function fetchRoles(namespace: string = 'default', signal?: AbortSignal): Promise<RolesResponse> {
    return request('/roles', { query: { namespace }, signal, fallback: "Couldn't load roles." })
}

export function fetchClusterRoles(signal?: AbortSignal): Promise<ClusterRolesResponse> {
    return request('/clusterroles', { signal, fallback: "Couldn't load cluster roles." })
}

export function fetchRoleBindings(namespace: string = 'default', signal?: AbortSignal): Promise<RoleBindingsResponse> {
    return request('/rolebindings', { query: { namespace }, signal, fallback: "Couldn't load role bindings." })
}

export function fetchClusterRoleBindings(signal?: AbortSignal): Promise<ClusterRoleBindingsResponse> {
    return request('/clusterrolebindings', { signal, fallback: "Couldn't load cluster role bindings." })
}
