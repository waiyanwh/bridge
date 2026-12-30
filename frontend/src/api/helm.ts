import { request, seg } from './client'

export interface HelmReleaseInfo {
    name: string
    namespace: string
    revision: number
    /** Helm's status word: `deployed`, `failed`, `pending-upgrade`, `superseded`, `uninstalling`, … */
    status: string
    chart: string
    chartVersion: string
    appVersion: string
    /** `YYYY-MM-DD HH:MM:SS` in the time zone of the machine Bridge runs on; the API sends no offset. */
    updated: string
    notes?: string
}

export interface HelmReleaseDetail extends HelmReleaseInfo {
    /** User-supplied values; `null` when the release runs on the chart's defaults. Can contain credentials. */
    values: Record<string, unknown> | null
    /** Every rendered manifest of the release, Secrets included. Never show or log it. */
    manifest?: string
}

export interface HelmRevisionInfo {
    revision: number
    updated: string
    status: string
    chart: string
    appVersion: string
    description: string
}

export interface HelmReleasesResponse {
    releases: HelmReleaseInfo[]
    count: number
}

export interface HelmValuesResponse {
    name: string
    namespace: string
    /** User-supplied values as YAML; `null\n` when there are none. Can contain credentials. */
    values: string
}

export interface HelmHistoryResponse {
    name: string
    namespace: string
    history: HelmRevisionInfo[]
}

/** `namespace` of `''` (or `all`) lists releases in every namespace. */
export function fetchHelmReleases(namespace: string = '', signal?: AbortSignal): Promise<HelmReleasesResponse> {
    return request('/helm/releases', {
        query: { namespace: namespace && namespace !== 'all' ? namespace : undefined },
        signal,
        fallback: "Couldn't load Helm releases.",
    })
}

export function fetchHelmRelease(namespace: string, name: string, signal?: AbortSignal): Promise<HelmReleaseDetail> {
    return request(`/helm/releases/${seg(namespace)}/${seg(name)}`, { signal, fallback: "Couldn't load this release." })
}

export function fetchHelmReleaseValues(namespace: string, name: string, signal?: AbortSignal): Promise<HelmValuesResponse> {
    return request(`/helm/releases/${seg(namespace)}/${seg(name)}/values`, { signal, fallback: "Couldn't load release values." })
}

export function fetchHelmReleaseHistory(namespace: string, name: string, signal?: AbortSignal): Promise<HelmHistoryResponse> {
    return request(`/helm/releases/${seg(namespace)}/${seg(name)}/history`, { signal, fallback: "Couldn't load release history." })
}
