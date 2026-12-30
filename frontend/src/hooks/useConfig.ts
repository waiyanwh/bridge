import {
    fetchConfigMap,
    fetchConfigMaps,
    fetchSecret,
    fetchSecrets,
    revealSecret,
    type ConfigMapDetailResponse,
    type ConfigMapsResponse,
    type SecretDetailResponse,
    type SecretsResponse,
} from '@/api'
import type { SecretReveal } from '@/types'
import { useClusterMutation, useClusterQuery } from './useClusterQuery'

/**
 * Whether `GET /configmaps` and `GET /secrets` list every namespace when asked for "all namespaces",
 * as the other lists do. When this is `false` the pages ask for a namespace instead.
 */
export const CONFIG_LISTS_SPAN_NAMESPACES: boolean = true

export function useConfigMaps(namespace: string, options: { enabled?: boolean } = {}) {
    return useClusterQuery<ConfigMapsResponse>({
        queryKey: ['configmaps', namespace],
        queryFn: (signal) => fetchConfigMaps(namespace, signal),
        enabled: options.enabled,
    })
}

export function useConfigMapDetail(namespace: string, name: string, enabled: boolean = true) {
    return useClusterQuery<ConfigMapDetailResponse>({
        queryKey: ['configmaps', 'detail', namespace, name],
        queryFn: (signal) => fetchConfigMap(namespace, name, signal),
        enabled: enabled && Boolean(namespace) && Boolean(name),
    })
}

/** Secret metadata only (type, key names, age). */
export function useSecrets(namespace: string, options: { enabled?: boolean } = {}) {
    return useClusterQuery<SecretsResponse>({
        queryKey: ['secrets', namespace],
        queryFn: (signal) => fetchSecrets(namespace, signal),
        enabled: options.enabled,
    })
}

/** Secret metadata only (keys, type, references). */
export function useSecretDetail(namespace: string, name: string, enabled: boolean = true) {
    return useClusterQuery<SecretDetailResponse>({
        queryKey: ['secrets', 'detail', namespace, name],
        queryFn: (signal) => fetchSecret(namespace, name, signal),
        enabled: enabled && Boolean(namespace) && Boolean(name),
    })
}

/**
 * Decoded secret values, fetched only when the user asks for them. This is a mutation rather than
 * a query so the values never enter the query cache, and they are dropped as soon as the view closes.
 */
export function useRevealSecret() {
    return useClusterMutation<SecretReveal, { namespace: string; name: string }>({
        mutationFn: ({ namespace, name }) => revealSecret(namespace, name),
        gcTime: 0,
    })
}
