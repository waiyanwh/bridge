import { Box } from 'lucide-react'
import {
    POD_NOUN,
    PodDetailSheet,
    podColumns,
    podColumnsAllNamespaces,
    podKey,
    podRowLabel,
    podSearchText,
} from '@/components/pods'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { ALL_NAMESPACES, useActiveNamespace, usePods, useUrlDetailSelection } from '@/hooks'

export function PodsPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const query = usePods(apiNamespace)
    const pods = query.data?.pods
    const selection = useUrlDetailSelection(pods, podKey)

    return (
        <>
            <PageHeader
                title="Pods"
                description={`Running instances of your workloads ${scope}.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={pods}
                query={query}
                columns={isAll ? podColumnsAllNamespaces : podColumns}
                keyExtractor={podKey}
                itemName={POD_NOUN}
                searchValue={podSearchText}
                searchPlaceholder="Search pods…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={podRowLabel}
                empty={{
                    icon: Box,
                    title: isAll ? 'No pods in this cluster' : `No pods in ${namespace}`,
                    description: isAll
                        ? 'Nothing is running in any namespace of this cluster.'
                        : 'Nothing is running in this namespace.',
                    action: isAll ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <PodDetailSheet
                pod={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
