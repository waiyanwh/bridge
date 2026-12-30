import {
    createAccess,
    fetchAccessKubeconfig,
    fetchAccessUsers,
    revokeAccess,
    type AccessKubeconfigResponse,
    type AccessUsersResponse,
    type CreateAccessRequest,
    type CreateAccessResponse,
    type RevokeAccessResponse,
} from '@/api'
import { useClusterMutation, useClusterQuery } from './useClusterQuery'

/**
 * A grant is a service account, a role and a role binding (plus a token secret when it never
 * expires), so creating or revoking one changes those lists and the overview's access counts too.
 */
const GRANT_OBJECT_KEYS = [['access'], ['dashboard-stats'], ['serviceaccounts'], ['roles'], ['rolebindings'], ['secrets']] as const

export function useAccessUsers() {
    return useClusterQuery<AccessUsersResponse>({ queryKey: ['access'], queryFn: fetchAccessUsers })
}

/**
 * The result contains a kubeconfig with a live token. `gcTime: 0` drops it from the mutation cache
 * as soon as nothing observes it; callers copy it into dialog state and call `reset()`.
 */
export function useCreateAccess() {
    return useClusterMutation<CreateAccessResponse, CreateAccessRequest>({
        mutationFn: createAccess,
        invalidates: GRANT_OBJECT_KEYS,
        gcTime: 0,
    })
}

export function useRevokeAccess() {
    return useClusterMutation<RevokeAccessResponse, { namespace: string; name: string }>({
        mutationFn: ({ namespace, name }) => revokeAccess(namespace, name),
        invalidates: GRANT_OBJECT_KEYS,
    })
}

/**
 * Issues a kubeconfig for an existing grant. It is a mutation, not a query: every call can mint a
 * new token, so it must only run when the user asks, and its result is never cached (`gcTime: 0`).
 */
export function useAccessKubeconfig() {
    return useClusterMutation<AccessKubeconfigResponse, { namespace: string; name: string }>({
        mutationFn: ({ namespace, name }) => fetchAccessKubeconfig(namespace, name),
        gcTime: 0,
    })
}
