import type { IngressBackend, IngressTLS } from '@/api'

/** A host name that can go into a URL as it is. Wildcards and anything unexpected are not. */
const HOST_NAME = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i

/** Whether a TLS entry names the host, directly or with a wildcard for its first label. */
export function hasCertificate(host: string, tls: IngressTLS[] | undefined): boolean {
    const wildcard = `*.${host.split('.').slice(1).join('.')}`
    return (tls ?? []).some((entry) => entry.hosts.some((name) => name === host || name === wildcard))
}

/**
 * The page to open for a host, or undefined when the host is a pattern. Without a TLS entry it is
 * plain HTTP, which works either way: a controller that adds TLS itself redirects to HTTPS.
 */
export function hostUrl(host: string, tls: IngressTLS[] | undefined): string | undefined {
    if (!HOST_NAME.test(host)) return undefined
    return `${hasCertificate(host, tls) ? 'https' : 'http'}://${host}`
}

export interface BackendLabel {
    /** Set when the backend is not a service: `StorageBucket.k8s.example.com`. */
    kind?: string
    /** `web:80` for a service, the object's name otherwise. */
    name: string
}

/** Where a path sends requests, or null when the ingress does not say. */
export function backendLabel({ service, resource }: IngressBackend): BackendLabel | null {
    if (service) return { name: service.port ? `${service.name}:${service.port}` : service.name }
    if (resource) return { kind: resource.apiGroup ? `${resource.kind}.${resource.apiGroup}` : resource.kind, name: resource.name }
    return null
}
