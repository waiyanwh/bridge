import type { ClusterRoleBindingInfo, ClusterRoleInfo, RoleBindingInfo, RoleInfo } from '@/api'
import { parseSubject, type BindingSubject } from './rbac'

/** The two things about a binding that are flagged in text. */
export const NO_SUBJECTS_LABEL = 'No subjects'
export const ROLE_MISSING_LABEL = 'Role not found'

/**
 * Whether the role a binding refers to exists. `unknown` while the roles have not loaded, when
 * they could not be loaded, or for a reference Bridge cannot look up; only `missing` is flagged.
 */
export type RoleRefState = 'found' | 'missing' | 'unknown'

/** A binding as the lists and the sheet show it: subjects parsed, role reference checked. */
export interface BindingRow {
    name: string
    /** Absent for a cluster role binding. */
    namespace?: string
    /** `Role` or `ClusterRole`. */
    roleKind: string
    roleRef: string
    roleState: RoleRefState
    subjects: BindingSubject[]
    age: string
    /** Lower-case text the search matches. */
    searchText: string
}

export type RoleBindingRow = BindingRow & { namespace: string }

/** Names of the roles a binding can refer to. A set is `undefined` until its list has loaded. */
export interface RoleIndex {
    /** `namespace/name` of every role in the namespaces being shown. */
    roles?: ReadonlySet<string>
    clusterRoles?: ReadonlySet<string>
}

interface ReferenceQuery<T> {
    data: T | undefined
    isError: boolean
    isFetching: boolean
    isFetchedAfterMount: boolean
}

/**
 * The data of a query that is only used to say "this does not exist", or `undefined` while it
 * cannot be trusted for that: a refresh failed, or what is cached from an earlier visit is still
 * being replaced. A missing answer, or an old one, is not a missing role.
 */
export function settledData<T>(query: ReferenceQuery<T>): T | undefined {
    if (query.isError || (query.isFetching && !query.isFetchedAfterMount)) return undefined
    return query.data
}

export function indexRoles(roles: RoleInfo[] | undefined): ReadonlySet<string> | undefined {
    return roles && new Set(roles.map((role) => `${role.namespace}/${role.name}`))
}

export function indexClusterRoles(roles: ClusterRoleInfo[] | undefined): ReadonlySet<string> | undefined {
    return roles && new Set(roles.map((role) => role.name))
}

type Binding = (RoleBindingInfo | ClusterRoleBindingInfo) & { namespace?: string }

function roleStateOf(binding: Binding, index: RoleIndex): RoleRefState {
    if (binding.roleKind === 'ClusterRole') {
        if (!index.clusterRoles) return 'unknown'
        return index.clusterRoles.has(binding.roleRef) ? 'found' : 'missing'
    }
    if (binding.roleKind === 'Role' && binding.namespace) {
        if (!index.roles) return 'unknown'
        return index.roles.has(`${binding.namespace}/${binding.roleRef}`) ? 'found' : 'missing'
    }
    return 'unknown'
}

const rows = new WeakMap<object, BindingRow>()

function toRow(binding: Binding, index: RoleIndex): BindingRow {
    const roleState = roleStateOf(binding, index)
    // Reuse the row while nothing about it changed, so the table does not re-render it on every refresh.
    const cached = rows.get(binding)
    if (cached && cached.roleState === roleState) return cached

    const subjects = (binding.subjects ?? []).map(parseSubject)
    const row: BindingRow = {
        name: binding.name,
        namespace: binding.namespace,
        roleKind: binding.roleKind,
        roleRef: binding.roleRef,
        roleState,
        subjects,
        age: binding.age,
        searchText: [
            binding.name,
            binding.namespace ?? '',
            binding.roleKind,
            binding.roleRef,
            ...subjects.map((subject) => `${subject.kind} ${subject.name}`),
            subjects.length === 0 ? NO_SUBJECTS_LABEL : '',
            roleState === 'missing' ? ROLE_MISSING_LABEL : '',
        ].join(' ').toLowerCase(),
    }
    rows.set(binding, row)
    return row
}

export function roleBindingRows(bindings: RoleBindingInfo[] | undefined, index: RoleIndex): RoleBindingRow[] | undefined {
    return bindings?.map((binding) => toRow(binding, index) as RoleBindingRow)
}

export function clusterRoleBindingRows(bindings: ClusterRoleBindingInfo[] | undefined, index: RoleIndex): BindingRow[] | undefined {
    return bindings?.map((binding) => toRow(binding, index))
}
