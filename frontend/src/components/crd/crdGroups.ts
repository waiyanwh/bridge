import type { CRDGroup, CRDResource } from '@/api'

export const GROUP_NOUN = { one: 'group', other: 'groups' }
export const KIND_NOUN = { one: 'kind', other: 'kinds' }

/** Query parameter of the explorer that names the groups which are unfolded, one per group. */
export const OPEN_GROUP_PARAM = 'open'

export const kindPath = (group: string, resource: CRDResource) =>
    `/crds/${encodeURIComponent(group)}/${encodeURIComponent(resource.version)}/${encodeURIComponent(resource.name)}`

/** The explorer with one group unfolded: the way back from a kind to its siblings. */
export const groupPath = (group: string) => `/crds?${OPEN_GROUP_PARAM}=${encodeURIComponent(group)}`

export interface VisibleGroup {
    name: string
    resources: CRDResource[]
}

/**
 * Groups whose name matches keep all their kinds; other groups keep the kinds that match.
 * `term` is lower case; an empty one matches everything.
 */
export function filterGroups(groups: CRDGroup[], term: string): VisibleGroup[] {
    const visible: VisibleGroup[] = []
    for (const group of groups) {
        const resources = group.resources ?? []
        if (!term || group.group.toLowerCase().includes(term)) {
            visible.push({ name: group.group, resources })
            continue
        }
        const matching = resources.filter((resource) =>
            `${resource.kind} ${resource.name}.${group.group} ${resource.version}`.toLowerCase().includes(term))
        if (matching.length > 0) visible.push({ name: group.group, resources: matching })
    }
    return visible
}
