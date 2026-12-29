import type { PVCInfo } from '@/api'
import { ageColumn, nameColumn, TextOrDash, withNamespaceColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { accessModesColumn, capacityColumn, statusColumn } from './columns'

/*
 * How a persistent volume claim is listed. The bound volume's name is left to the detail sheet and
 * the search: it is a generated id that would take the room the claim's own name needs.
 */

export const PVC_NOUN = { one: 'volume claim', other: 'volume claims' }
export const pvcKey = (claim: PVCInfo) => `${claim.namespace}/${claim.name}`
export const pvcSearchText = (claim: PVCInfo) =>
    `${claim.name} ${claim.namespace} ${claim.status} ${claim.capacity} ${claim.storageClass} ${claim.volumeName} ${(claim.accessModes ?? []).join(' ')}`
export const pvcRowLabel = (claim: PVCInfo) => `Open details for volume claim ${claim.name}`

/** Until a claim is bound, the size the API reports is what was asked for, not what it got. */
export const isUnbound = (claim: PVCInfo) => claim.status === 'Pending'

const claimCapacityColumn = capacityColumn<PVCInfo>({
    hideBelow: 'sm',
    title: (claim) => (claim.capacity && isUnbound(claim) ? `${claim.capacity} requested, not bound yet` : claim.capacity || undefined),
})

const storageClassColumn: Column<PVCInfo> = {
    key: 'storageClass',
    header: 'Storage class',
    width: '9rem',
    sortable: true,
    hideBelow: 'md',
    className: 'text-muted-foreground',
    title: (claim) => claim.storageClass || undefined,
    render: (claim) => <TextOrDash value={claim.storageClass} />,
}

export const pvcColumns: Column<PVCInfo>[] = [
    nameColumn<PVCInfo>(),
    statusColumn<PVCInfo>(),
    claimCapacityColumn,
    accessModesColumn<PVCInfo>({ hideBelow: 'lg' }),
    storageClassColumn,
    ageColumn<PVCInfo>(),
]

/** With Namespace added, for lists that span namespaces. The others give way to it sooner, so the name stays readable. */
export const pvcColumnsAllNamespaces = withNamespaceColumn<PVCInfo>([
    nameColumn(),
    statusColumn(),
    { ...claimCapacityColumn, hideBelow: 'md' },
    accessModesColumn({ hideBelow: 'xl' }),
    { ...storageClassColumn, hideBelow: 'lg' },
    ageColumn(),
])
