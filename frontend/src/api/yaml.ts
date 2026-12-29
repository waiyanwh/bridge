import { request, seg } from './client'

export interface ResourceYAML {
    yaml: string
    resourceType: string
    name: string
    namespace: string
}

/** The route always has a namespace segment; cluster-scoped kinds (nodes, cluster roles, …) put `_` there. */
function namespaceSegment(namespace: string): string {
    return seg(namespace || '_')
}

function crdQuery(group?: string, version?: string) {
    // The backend needs both to resolve a custom resource; core kinds use neither.
    return group && version ? { group, version } : undefined
}

export function fetchResourceYAML(
    resourceType: string,
    namespace: string,
    name: string,
    group?: string,
    version?: string,
    signal?: AbortSignal,
): Promise<ResourceYAML> {
    return request(`/yaml/${seg(resourceType)}/${namespaceSegment(namespace)}/${seg(name)}`, {
        query: crdQuery(group, version),
        signal,
        fallback: "Couldn't load the YAML for this resource.",
    })
}

export function applyResourceYAML(
    resourceType: string,
    namespace: string,
    name: string,
    yaml: string,
    group?: string,
    version?: string,
): Promise<{ message: string; name: string }> {
    return request(`/yaml/${seg(resourceType)}/${namespaceSegment(namespace)}/${seg(name)}`, {
        method: 'PUT',
        query: crdQuery(group, version),
        body: { yaml },
        fallback: "Couldn't apply the YAML.",
    })
}
