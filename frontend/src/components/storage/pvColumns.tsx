import type { PVInfo } from '@/api'
import { ageColumn, nameColumn, TextOrDash } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { capacityColumn, statusColumn } from './columns'

/*
 * How a persistent volume is listed. Volumes belong to the cluster, so there is no namespace column.
 * Access modes are in the detail sheet and the search; the claim says more about a volume than they do.
 */

export const PV_NOUN = { one: 'persistent volume', other: 'persistent volumes' }
export const pvKey = (volume: PVInfo) => volume.name
export const pvSearchText = (volume: PVInfo) =>
    `${volume.name} ${volume.status} ${volume.capacity} ${volume.claim} ${volume.storageClass} ${volume.reclaimPolicy} ${(volume.accessModes ?? []).join(' ')}`
export const pvRowLabel = (volume: PVInfo) => `Open details for persistent volume ${volume.name}`

/** The claim a volume is tied to. The API sends it as `namespace/name`; neither part can contain a slash. */
export function claimReference(volume: PVInfo): { namespace: string; name: string } | null {
    const claim = volume.claim ?? ''
    const slash = claim.indexOf('/')
    if (slash < 0) return claim ? { namespace: '', name: claim } : null
    return { namespace: claim.slice(0, slash), name: claim.slice(slash + 1) }
}

export const pvColumns: Column<PVInfo>[] = [
    nameColumn<PVInfo>(),
    statusColumn<PVInfo>(),
    capacityColumn<PVInfo>({ hideBelow: 'sm' }),
    {
        key: 'claim',
        header: 'Claim',
        width: '22%',
        sortable: true,
        hideBelow: 'md',
        className: 'font-mono text-[0.8125rem] text-muted-foreground',
        title: (volume) => volume.claim || undefined,
        render: (volume) => <TextOrDash value={volume.claim} />,
    },
    {
        key: 'storageClass',
        header: 'Storage class',
        width: '9rem',
        sortable: true,
        hideBelow: 'lg',
        className: 'text-muted-foreground',
        title: (volume) => volume.storageClass || undefined,
        render: (volume) => <TextOrDash value={volume.storageClass} />,
    },
    {
        key: 'reclaimPolicy',
        header: 'Reclaim policy',
        width: '9.5rem',
        sortable: true,
        hideBelow: 'xl',
        className: 'text-muted-foreground',
        title: (volume) => volume.reclaimPolicy || undefined,
        render: (volume) => <TextOrDash value={volume.reclaimPolicy} />,
    },
    ageColumn<PVInfo>(),
]
