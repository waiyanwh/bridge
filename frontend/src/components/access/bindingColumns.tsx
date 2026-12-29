import { ageColumn, nameColumn, withNamespaceColumn } from '@/components/resource'
import { Badge } from '@/components/ui/badge'
import type { Column } from '@/components/ui/data-table'
import { NO_SUBJECTS_LABEL, ROLE_MISSING_LABEL, type BindingRow, type RoleBindingRow } from './bindings'

/* How role bindings and cluster role bindings are listed. Both kinds share their columns. */

export const ROLE_BINDING_NOUN = { one: 'role binding', other: 'role bindings' }
export const CLUSTER_ROLE_BINDING_NOUN = { one: 'cluster role binding', other: 'cluster role bindings' }

export const roleBindingKey = (binding: RoleBindingRow) => `${binding.namespace}/${binding.name}`
export const clusterRoleBindingKey = (binding: BindingRow) => binding.name
export const bindingSearchText = (binding: BindingRow) => binding.searchText
export const roleBindingRowLabel = (binding: BindingRow) => `Open details for role binding ${binding.name}`
export const clusterRoleBindingRowLabel = (binding: BindingRow) => `Open details for cluster role binding ${binding.name}`

/** `ClusterRole/view`, the way `kubectl get rolebinding -o wide` writes a role reference. */
export const roleRefText = (binding: BindingRow) => `${binding.roleKind}/${binding.roleRef}`

const TITLE_SUBJECTS = 10

/** The first subjects, one per line, for the hover text of the count. */
function subjectsTitle(binding: BindingRow): string {
    if (binding.subjects.length === 0) return NO_SUBJECTS_LABEL
    const lines = binding.subjects.slice(0, TITLE_SUBJECTS).map((subject) => `${subject.kind}: ${subject.name}`)
    const rest = binding.subjects.length - lines.length
    return rest > 0 ? `${lines.join('\n')}\nand ${rest} more` : lines.join('\n')
}

/** `clusterOnly` leaves out the kind of the role: a cluster role binding can only refer to a cluster role. */
function columnsFor<T extends BindingRow>({ clusterOnly = false } = {}): Column<T>[] {
    return [
        nameColumn<T>(),
        {
            key: 'role',
            header: clusterOnly ? 'Cluster role' : 'Role',
            width: '32%',
            sortable: true,
            sortingFn: (a, b) => roleRefText(a).localeCompare(roleRefText(b), undefined, { numeric: true }),
            title: (binding) => (binding.roleState === 'missing' ? `${roleRefText(binding)} (${ROLE_MISSING_LABEL.toLowerCase()})` : roleRefText(binding)),
            render: (binding) => (
                <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 align-middle">
                    {/* Whole in the stacked cards of a narrow screen, where nothing can be hovered. */}
                    <span className="min-w-0 [overflow-wrap:anywhere] md:truncate">
                        {clusterOnly ? null : <span className="text-muted-foreground">{binding.roleKind}/</span>}
                        <span className="font-mono text-[0.8125rem]">{binding.roleRef}</span>
                    </span>
                    {binding.roleState === 'missing' ? (
                        <Badge variant="warning" className="shrink-0">Not found</Badge>
                    ) : null}
                </span>
            ),
        },
        {
            key: 'subjects',
            header: 'Subjects',
            width: '8.5rem',
            align: 'right',
            sortable: true,
            // Ascending brings bindings without subjects to the top.
            sortingFn: (a, b) => a.subjects.length - b.subjects.length,
            title: subjectsTitle,
            render: (binding) => (binding.subjects.length === 0
                ? <Badge variant="warning">{NO_SUBJECTS_LABEL}</Badge>
                : <span className="tabular-nums text-muted-foreground">{binding.subjects.length}</span>),
        },
        ageColumn<T>({ hideBelow: 'sm' }),
    ]
}

export const roleBindingColumns: Column<RoleBindingRow>[] = columnsFor<RoleBindingRow>()
// The namespace column takes room, so the count and the age wait for a wider table than on their own.
export const roleBindingColumnsAllNamespaces = withNamespaceColumn(
    roleBindingColumns.map((column): Column<RoleBindingRow> => (
        column.key === 'subjects' ? { ...column, hideBelow: 'md' } : column.key === 'age' ? { ...column, hideBelow: 'lg' } : column
    )),
)
export const clusterRoleBindingColumns: Column<BindingRow>[] = columnsFor<BindingRow>({ clusterOnly: true })
