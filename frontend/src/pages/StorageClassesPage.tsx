import { SquareStack } from 'lucide-react'
import {
    STORAGE_CLASS_NOUN,
    StorageClassDetailSheet,
    storageClassColumns,
    storageClassKey,
    storageClassRowLabel,
    storageClassSearchText,
} from '@/components/storage'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { useStorageClasses, useUrlDetailSelection } from '@/hooks'

export function StorageClassesPage() {
    const query = useStorageClasses()
    const storageClasses = query.data?.storageClasses
    const selection = useUrlDetailSelection(storageClasses, storageClassKey)

    return (
        <>
            <PageHeader
                title="Storage Classes"
                description="The kinds of storage this cluster can create for volume claims."
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={storageClasses}
                query={query}
                columns={storageClassColumns}
                keyExtractor={storageClassKey}
                itemName={STORAGE_CLASS_NOUN}
                searchValue={storageClassSearchText}
                searchPlaceholder="Search storage classes…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={storageClassRowLabel}
                empty={{
                    icon: SquareStack,
                    title: 'No storage classes in this cluster',
                    description: 'Without a storage class, volumes are not created on demand. Each one has to be created by hand.',
                }}
            />

            <StorageClassDetailSheet
                storageClass={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
