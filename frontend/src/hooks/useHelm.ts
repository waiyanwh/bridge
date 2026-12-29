import {
    fetchHelmRelease,
    fetchHelmReleaseHistory,
    fetchHelmReleaseValues,
    fetchHelmReleases,
    type HelmHistoryResponse,
    type HelmReleaseDetail,
    type HelmReleasesResponse,
    type HelmValuesResponse,
} from '@/api'
import { useClusterQuery } from './useClusterQuery'

/** `namespace` of `''` lists releases in every namespace. */
export function useHelmReleases(namespace: string) {
    return useClusterQuery<HelmReleasesResponse>({
        queryKey: ['helm', 'releases', namespace],
        queryFn: (signal) => fetchHelmReleases(namespace, signal),
    })
}

/**
 * One release with its notes. The answer also carries the release's values and rendered manifests,
 * which can hold credentials: it is fetched once per revision and dropped as soon as nothing shows it.
 */
export function useHelmRelease(namespace: string, name: string, enabled: boolean = true, revision?: number) {
    return useClusterQuery<HelmReleaseDetail>({
        queryKey: ['helm', 'release', namespace, name, revision ?? null],
        queryFn: (signal) => fetchHelmRelease(namespace, name, signal),
        enabled: enabled && Boolean(namespace) && Boolean(name),
        poll: false,
        gcTime: 0,
    })
}

/** The values a release was installed with. They can hold credentials, so they are not kept after the view closes. */
export function useHelmReleaseValues(namespace: string, name: string, enabled: boolean = true, revision?: number) {
    return useClusterQuery<HelmValuesResponse>({
        queryKey: ['helm', 'values', namespace, name, revision ?? null],
        queryFn: (signal) => fetchHelmReleaseValues(namespace, name, signal),
        enabled: enabled && Boolean(namespace) && Boolean(name),
        poll: false,
        gcTime: 0,
    })
}

export function useHelmReleaseHistory(namespace: string, name: string, enabled: boolean = true) {
    return useClusterQuery<HelmHistoryResponse>({
        queryKey: ['helm', 'history', namespace, name],
        queryFn: (signal) => fetchHelmReleaseHistory(namespace, name, signal),
        enabled: enabled && Boolean(namespace) && Boolean(name),
    })
}
