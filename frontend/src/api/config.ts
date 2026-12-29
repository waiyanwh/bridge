import type { BinaryKeyInfo, ConfigMapInfo, SecretInfo, SecretReveal } from '@/types'
import { request, seg } from './client'

export interface ConfigMapsResponse {
    configMaps: ConfigMapInfo[]
    namespace: string
    count: number
}

export interface SecretsResponse {
    secrets: SecretInfo[]
    namespace: string
    count: number
}

export interface ResourceReference {
    kind: string
    name: string
    namespace: string
}

export interface ConfigMapDetailResponse {
    name: string
    namespace: string
    keys: string[]
    /** Left out by the API when the ConfigMap has no text values. */
    data?: Record<string, string>
    /** Left out by the API when the ConfigMap has no binary values. */
    binaryData?: BinaryKeyInfo[]
    age: string
    referencedBy: ResourceReference[]
    /** Kinds that could not be searched for references, e.g. because you may not list them. */
    unchecked: string[]
}

/** Secret metadata only. Values are returned by {@link revealSecret} alone. */
export interface SecretDetailResponse {
    name: string
    namespace: string
    type: string
    keys: string[]
    age: string
    referencedBy: ResourceReference[]
    /** Kinds that could not be searched for references, e.g. because you may not list them. */
    unchecked: string[]
}

export function fetchConfigMaps(namespace: string = 'default', signal?: AbortSignal): Promise<ConfigMapsResponse> {
    return request('/configmaps', { query: { namespace }, signal, fallback: "Couldn't load ConfigMaps." })
}

export function fetchConfigMap(namespace: string, name: string, signal?: AbortSignal): Promise<ConfigMapDetailResponse> {
    return request(`/configmaps/${seg(namespace)}/${seg(name)}`, { signal, fallback: "Couldn't load this ConfigMap." })
}

export function fetchSecrets(namespace: string = 'default', signal?: AbortSignal): Promise<SecretsResponse> {
    return request('/secrets', { query: { namespace }, signal, fallback: "Couldn't load secrets." })
}

export function fetchSecret(namespace: string, name: string, signal?: AbortSignal): Promise<SecretDetailResponse> {
    return request(`/secrets/${seg(namespace)}/${seg(name)}`, { signal, fallback: "Couldn't load this secret." })
}

/** Returns decoded secret values. Call only when the user explicitly asks to reveal them; never cache the result. */
export function revealSecret(namespace: string, name: string, signal?: AbortSignal): Promise<SecretReveal> {
    return request(`/secrets/${seg(namespace)}/${seg(name)}/reveal`, { signal, fallback: "Couldn't reveal this secret." })
}
