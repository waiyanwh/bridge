import type { ClusterRoleInfo, PolicyRule, RoleInfo } from '@/api'
import { ageColumn, Dash, nameColumn, withNamespaceColumn } from '@/components/resource'
import { Badge } from '@/components/ui/badge'
import type { Column } from '@/components/ui/data-table'
import { cn } from '@/lib/utils'
import { ROLE_MARKER_DETAIL, ROLE_MARKER_LABEL, summarizeRole, type RoleMarker } from './rbac'

/* How roles and cluster roles are listed. Both kinds share their columns; only roles have a namespace. */

export const ROLE_NOUN = { one: 'role', other: 'roles' }
export const CLUSTER_ROLE_NOUN = { one: 'cluster role', other: 'cluster roles' }

export const roleKey = (role: RoleInfo) => `${role.namespace}/${role.name}`
export const clusterRoleKey = (role: ClusterRoleInfo) => role.name

// The marker words are part of the text, so "secrets" finds every role that can read them. Rules
// themselves are left out: built-in roles list hundreds of resources and every search would match.
export const roleSearchText = (role: RoleInfo) => `${role.name} ${role.namespace} ${summarizeRole(role).markerText}`
export const clusterRoleSearchText = (role: ClusterRoleInfo) => `${role.name} ${summarizeRole(role).markerText}`

export const roleRowLabel = (role: RoleInfo) => `Open details for role ${role.name}`
export const clusterRoleRowLabel = (role: ClusterRoleInfo) => `Open details for cluster role ${role.name}`

const MARKER_VARIANT: Record<RoleMarker, 'warning' | 'info'> = {
    'full-access': 'warning',
    wildcard: 'warning',
    'reads-secrets': 'info',
}

interface RoleLike {
    name: string
    rules: PolicyRule[] | null | undefined
    age: string
}

/** The text-labelled markers of a role: full access, a wildcard rule, reading secrets. Nothing when there are none. */
export function RoleMarkers({ role, wrap = false }: { role: RoleLike; wrap?: boolean }) {
    const { markers } = summarizeRole(role)
    if (markers.length === 0) return null
    return (
        // In a table cell the markers stay on one line, so every row keeps the same height.
        <span className={cn('inline-flex max-w-full items-center gap-1.5 align-middle', wrap && 'flex-wrap')}>
            {markers.map((marker, index) => (
                // The first marker is the serious one and is never cut; a second one gives way.
                <Badge key={marker} variant={MARKER_VARIANT[marker]} title={ROLE_MARKER_DETAIL[marker]} className={index === 0 ? 'shrink-0' : 'min-w-0'}>
                    <span className="truncate">{ROLE_MARKER_LABEL[marker]}</span>
                </Badge>
            ))}
        </span>
    )
}

function columnsFor<T extends RoleLike>(): Column<T>[] {
    return [
        nameColumn<T>(),
        {
            key: 'access',
            header: 'Sensitive access',
            width: '13rem',
            sortable: true,
            // Ascending brings the roles that grant the most to the top.
            sortingFn: (a, b) => summarizeRole(a).rank - summarizeRole(b).rank,
            title: (role) => summarizeRole(role).markers.map((marker) => ROLE_MARKER_DETAIL[marker]).join(' ') || undefined,
            render: (role) => (summarizeRole(role).markers.length > 0 ? <RoleMarkers role={role} /> : <Dash />),
        },
        {
            key: 'rules',
            header: 'Rules',
            width: '6.5rem',
            align: 'right',
            hideBelow: 'md',
            sortable: true,
            sortingFn: (a, b) => (a.rules?.length ?? 0) - (b.rules?.length ?? 0),
            className: 'tabular-nums text-muted-foreground',
            render: (role) => role.rules?.length ?? 0,
        },
        ageColumn<T>({ hideBelow: 'sm' }),
    ]
}

export const roleColumns: Column<RoleInfo>[] = columnsFor<RoleInfo>()
// The namespace column takes room, so the count and the age wait for a wider table than on their own.
export const roleColumnsAllNamespaces = withNamespaceColumn(
    roleColumns.map((column): Column<RoleInfo> => (
        column.key === 'rules' ? { ...column, hideBelow: 'lg' } : column.key === 'age' ? { ...column, hideBelow: 'md' } : column
    )),
)
export const clusterRoleColumns: Column<ClusterRoleInfo>[] = columnsFor<ClusterRoleInfo>()
