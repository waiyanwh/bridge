import { Cylinder } from 'lucide-react'
import { PV_NOUN, PVDetailSheet, pvColumns, pvKey, pvRowLabel, pvSearchText } from '@/components/storage'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { usePVs, useUrlDetailSelection } from '@/hooks'

export function PVsPage() {
    const query = usePVs()
    const volumes = query.data?.pvs
    const selection = useUrlDetailSelection(volumes, pvKey)

    return (
        <>
            <PageHeader
                title="Persistent Volumes"
                description="Pieces of storage in this cluster and the claims that use them."
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={volumes}
                query={query}
                columns={pvColumns}
                keyExtractor={pvKey}
                itemName={PV_NOUN}
                searchValue={pvSearchText}
                searchPlaceholder="Search persistent volumes…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={pvRowLabel}
                empty={{
                    icon: Cylinder,
                    title: 'No persistent volumes in this cluster',
                    description: 'A volume appears here when a claim is fulfilled, or when someone creates one by hand.',
                }}
            />

            <PVDetailSheet
                volume={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
