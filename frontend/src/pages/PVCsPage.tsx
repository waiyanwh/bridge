import { HardDrive } from 'lucide-react'
import {
    PVC_NOUN,
    PVCDetailSheet,
    pvcColumns,
    pvcColumnsAllNamespaces,
    pvcKey,
    pvcRowLabel,
    pvcSearchText,
} from '@/components/storage'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { ALL_NAMESPACES, useActiveNamespace, usePVCs, useUrlDetailSelection } from '@/hooks'

export function PVCsPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const query = usePVCs(apiNamespace)
    const claims = query.data?.pvcs
    const selection = useUrlDetailSelection(claims, pvcKey)

    return (
        <>
            <PageHeader
                title="Volume Claims"
                description={`Requests for persistent storage ${scope}.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={claims}
                query={query}
                columns={isAll ? pvcColumnsAllNamespaces : pvcColumns}
                keyExtractor={pvcKey}
                itemName={PVC_NOUN}
                searchValue={pvcSearchText}
                searchPlaceholder="Search volume claims…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={pvcRowLabel}
                empty={{
                    icon: HardDrive,
                    title: isAll ? 'No volume claims in this cluster' : `No volume claims in ${namespace}`,
                    description: isAll
                        ? 'A volume claim asks for storage that outlives a pod. No workload has made one yet.'
                        : 'A volume claim asks for storage that outlives a pod. No workload in this namespace has made one.',
                    action: isAll ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <PVCDetailSheet
                claim={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
