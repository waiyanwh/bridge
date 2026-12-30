import { request, seg } from './client'

/**
 * What a grant may do. The backend turns this into ONE rule on the grant's role: every verb on
 * every resource, in the API groups `""` (core), `apps`, `batch` and `extensions`. Verbs cannot
 * differ per resource, and resources of other groups (ingresses, autoscalers) are not covered.
 */
export interface AccessPermissions {
    resources: string[]
    verbs: string[]
}

export interface CreateAccessRequest {
    /**
     * Names the grant. The backend lowercases it, turns spaces and underscores into hyphens, drops
     * everything else that is not a letter, digit or hyphen and cuts it to 63 characters; the
     * result is the base name of the objects it creates (`<name>-sa`, `<name>-role`, `<name>-binding`).
     */
    userLabel: string
    namespace: string
    permissions: AccessPermissions
    /** Go duration such as `1h` or `168h`, at least 10 minutes; `0` grants access that never expires. */
    duration: string
}

export interface CreateAccessResponse {
    /** Contains a live token. Keep it in memory only. */
    kubeconfig: string
    serviceAccount: string
    role: string
    roleBinding: string
    /** RFC 3339. Absent for access that never expires. */
    expiresAt?: string
    message: string
}

export interface BridgeAccessUser {
    /** Base name of the grant; its objects are `<name>-sa`, `<name>-role` and `<name>-binding`. */
    name: string
    namespace: string
    username: string
    /**
     * Usually the `bridge.io/created-at` label, which has dashes where a timestamp has colons
     * (`2026-12-25T06-51-05Z`) and is therefore not parseable by `Date`. RFC 3339 when the label is missing.
     */
    createdAt: string
    /** RFC 3339. Absent for access that never expires. An expired grant stays listed until Bridge cleans it up. */
    expiresAt?: string
    serviceAccount: string
    role: string
    roleBinding: string
}

export interface AccessUsersResponse {
    users: BridgeAccessUser[]
    count: number
}

export interface AccessKubeconfigResponse {
    /** Contains a live token. Keep it in memory only. */
    kubeconfig: string
    expiresAt?: string
    username: string
    namespace: string
}

export interface RevokeAccessResponse {
    message: string
}

export function fetchAccessUsers(signal?: AbortSignal): Promise<AccessUsersResponse> {
    return request('/bridge/access', { signal, fallback: "Couldn't load team access grants." })
}

export function createAccess(req: CreateAccessRequest): Promise<CreateAccessResponse> {
    return request('/bridge/access', { method: 'POST', body: req, fallback: "Couldn't create the access grant." })
}

export function revokeAccess(namespace: string, name: string): Promise<RevokeAccessResponse> {
    return request(`/bridge/access/${seg(namespace)}/${seg(name)}`, { method: 'DELETE', fallback: `Couldn't revoke access for ${name}.` })
}

/**
 * Returns a kubeconfig for an existing grant. For a grant with an expiry the backend mints a NEW
 * token on every call (valid until the grant expires); for one without it returns the stored
 * long-lived token. Either way the result is a credential: keep it in memory only.
 */
export function fetchAccessKubeconfig(namespace: string, name: string, signal?: AbortSignal): Promise<AccessKubeconfigResponse> {
    return request(`/bridge/access/${seg(namespace)}/${seg(name)}/kubeconfig`, { signal, fallback: "Couldn't generate the kubeconfig." })
}
