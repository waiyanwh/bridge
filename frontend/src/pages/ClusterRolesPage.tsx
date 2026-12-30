import { useMemo, useState } from 'react'
import { ShieldPlus } from 'lucide-react'
import {
    CLUSTER_ROLE_NOUN,
    RoleDetailSheet,
    SystemEntriesToggle,
    clusterRoleColumns,
    clusterRoleKey,
    clusterRoleRowLabel,
    clusterRoleSearchText,
    isSystemName,
} from '@/components/access'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { useClusterRoles, useUrlDetailSelection } from '@/hooks'
import { formatCount } from '@/lib/format'

export function ClusterRolesPage() {
    const query = useClusterRoles()
    const roles = query.data?.clusterRoles
    const [hideSystem, setHideSystem] = useState(false)

    const systemCount = useMemo(() => roles?.filter((role) => isSystemName(role.name)).length, [roles])
    const shown = useMemo(
        () => (hideSystem ? roles?.filter((role) => !isSystemName(role.name)) : roles),
        [roles, hideSystem],
    )
    // Looked up in the full list: hiding the built-in roles must not make an open sheet claim its role is gone.
    const selection = useUrlDetailSelection(roles, clusterRoleKey)
    const onlySystem = hideSystem && (roles?.length ?? 0) > 0

    return (
        <>
            <PageHeader
                title="Cluster Roles"
                description="Sets of permissions defined for the whole cluster. A binding decides who gets one, and where."
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={shown}
                query={query}
                columns={clusterRoleColumns}
                keyExtractor={clusterRoleKey}
                itemName={CLUSTER_ROLE_NOUN}
                searchValue={clusterRoleSearchText}
                searchPlaceholder="Search cluster roles…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={clusterRoleRowLabel}
                toolbar={<SystemEntriesToggle hidden={hideSystem} onHiddenChange={setHideSystem} count={systemCount} noun="roles" />}
                empty={onlySystem ? {
                    icon: ShieldPlus,
                    title: 'Only built-in cluster roles',
                    description: `All ${formatCount(roles?.length ?? 0, CLUSTER_ROLE_NOUN)} in this cluster are system: roles, which are hidden.`,
                    action: (
                        <Button variant="outline" size="sm" onClick={() => setHideSystem(false)}>
                            Show system roles
                        </Button>
                    ),
                } : {
                    icon: ShieldPlus,
                    title: 'No cluster roles in this cluster',
                    description: 'Kubernetes normally creates a set of built-in cluster roles, such as view and edit.',
                }}
            />

            <RoleDetailSheet
                role={selection.item}
                clusterScoped
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
