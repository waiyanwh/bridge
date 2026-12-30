import { Shield } from 'lucide-react'
import {
    ROLE_NOUN,
    RoleDetailSheet,
    roleColumns,
    roleColumnsAllNamespaces,
    roleKey,
    roleRowLabel,
    roleSearchText,
} from '@/components/access'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { ALL_NAMESPACES, useActiveNamespace, useRoles, useUrlDetailSelection } from '@/hooks'

export function RolesPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const query = useRoles(apiNamespace)
    const roles = query.data?.roles
    const selection = useUrlDetailSelection(roles, roleKey)

    return (
        <>
            <PageHeader
                title="Roles"
                description={`Sets of permissions that apply inside one namespace, listed ${scope}.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={roles}
                query={query}
                columns={isAll ? roleColumnsAllNamespaces : roleColumns}
                keyExtractor={roleKey}
                itemName={ROLE_NOUN}
                searchValue={roleSearchText}
                searchPlaceholder="Search roles…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={roleRowLabel}
                empty={{
                    icon: Shield,
                    title: isAll ? 'No roles in this cluster' : `No roles in ${namespace}`,
                    description: isAll
                        ? 'No namespace defines roles of its own. Cluster roles can still be bound in any namespace.'
                        : 'This namespace defines no roles of its own. Cluster roles can still be bound here.',
                    action: isAll ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <RoleDetailSheet
                role={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
