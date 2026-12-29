import { useMemo, useState } from 'react'
import { Waypoints } from 'lucide-react'
import {
    BindingDetailSheet,
    CLUSTER_ROLE_BINDING_NOUN,
    SystemEntriesToggle,
    bindingSearchText,
    clusterRoleBindingColumns,
    clusterRoleBindingKey,
    clusterRoleBindingRowLabel,
    clusterRoleBindingRows,
    indexClusterRoles,
    isSystemName,
    settledData,
} from '@/components/access'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { useClusterRoleBindings, useClusterRoles, useUrlDetailSelection } from '@/hooks'
import { formatCount } from '@/lib/format'

export function ClusterRoleBindingsPage() {
    const query = useClusterRoleBindings()
    // Only used to tell whether the cluster role a binding refers to exists; see `settledData` for when it is not used.
    const clusterRolesQuery = useClusterRoles()
    const clusterRoles = settledData(clusterRolesQuery)?.clusterRoles
    const [hideSystem, setHideSystem] = useState(false)

    const bindings = useMemo(
        () => clusterRoleBindingRows(query.data?.clusterRoleBindings, { clusterRoles: indexClusterRoles(clusterRoles) }),
        [query.data, clusterRoles],
    )
    const systemCount = useMemo(() => bindings?.filter((binding) => isSystemName(binding.name)).length, [bindings])
    const shown = useMemo(
        () => (hideSystem ? bindings?.filter((binding) => !isSystemName(binding.name)) : bindings),
        [bindings, hideSystem],
    )
    // Looked up in the full list: hiding the built-in bindings must not make an open sheet claim its binding is gone.
    const selection = useUrlDetailSelection(bindings, clusterRoleBindingKey)
    const onlySystem = hideSystem && (bindings?.length ?? 0) > 0

    return (
        <>
            <PageHeader
                title="Cluster Role Bindings"
                description="Who is given which cluster role across the whole cluster."
                actions={<RefreshButton onRefresh={() => Promise.all([query.refetch(), clusterRolesQuery.refetch()])} />}
            />

            <DataTable
                data={shown}
                query={query}
                columns={clusterRoleBindingColumns}
                keyExtractor={clusterRoleBindingKey}
                itemName={CLUSTER_ROLE_BINDING_NOUN}
                searchValue={bindingSearchText}
                searchPlaceholder="Search bindings, subjects…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={clusterRoleBindingRowLabel}
                toolbar={<SystemEntriesToggle hidden={hideSystem} onHiddenChange={setHideSystem} count={systemCount} noun="bindings" />}
                empty={onlySystem ? {
                    icon: Waypoints,
                    title: 'Only built-in cluster role bindings',
                    description: `All ${formatCount(bindings?.length ?? 0, CLUSTER_ROLE_BINDING_NOUN)} in this cluster are system: bindings, which are hidden.`,
                    action: (
                        <Button variant="outline" size="sm" onClick={() => setHideSystem(false)}>
                            Show system bindings
                        </Button>
                    ),
                } : {
                    icon: Waypoints,
                    title: 'No cluster role bindings in this cluster',
                    description: 'Kubernetes normally creates built-in cluster role bindings for its own components.',
                }}
            />

            <BindingDetailSheet
                binding={selection.item}
                clusterScoped
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
