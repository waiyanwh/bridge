import { useMemo } from 'react'
import { Link2 } from 'lucide-react'
import {
    BindingDetailSheet,
    ROLE_BINDING_NOUN,
    bindingSearchText,
    indexClusterRoles,
    indexRoles,
    roleBindingColumns,
    roleBindingColumnsAllNamespaces,
    roleBindingKey,
    roleBindingRowLabel,
    roleBindingRows,
    settledData,
} from '@/components/access'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { ALL_NAMESPACES, useActiveNamespace, useClusterRoles, useRoleBindings, useRoles, useUrlDetailSelection } from '@/hooks'

export function RoleBindingsPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const query = useRoleBindings(apiNamespace)
    // Only used to tell whether the role a binding refers to exists; see `settledData` for when it is not used.
    const rolesQuery = useRoles(apiNamespace)
    const clusterRolesQuery = useClusterRoles()
    const roles = settledData(rolesQuery)?.roles
    const clusterRoles = settledData(clusterRolesQuery)?.clusterRoles

    const bindings = useMemo(
        () => roleBindingRows(query.data?.roleBindings, { roles: indexRoles(roles), clusterRoles: indexClusterRoles(clusterRoles) }),
        [query.data, roles, clusterRoles],
    )
    const selection = useUrlDetailSelection(bindings, roleBindingKey)

    return (
        <>
            <PageHeader
                title="Role Bindings"
                description={`Who is given which role inside a namespace, listed ${scope}.`}
                actions={<RefreshButton onRefresh={() => Promise.all([query.refetch(), rolesQuery.refetch(), clusterRolesQuery.refetch()])} />}
            />

            <DataTable
                data={bindings}
                query={query}
                columns={isAll ? roleBindingColumnsAllNamespaces : roleBindingColumns}
                keyExtractor={roleBindingKey}
                itemName={ROLE_BINDING_NOUN}
                searchValue={bindingSearchText}
                searchPlaceholder="Search bindings, subjects…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={roleBindingRowLabel}
                empty={{
                    icon: Link2,
                    title: isAll ? 'No role bindings in this cluster' : `No role bindings in ${namespace}`,
                    description: isAll
                        ? 'Nobody is given a role through a binding in any namespace. Cluster role bindings can still apply.'
                        : 'Nobody is given a role through a binding in this namespace. Cluster role bindings can still apply.',
                    action: isAll ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <BindingDetailSheet
                binding={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
