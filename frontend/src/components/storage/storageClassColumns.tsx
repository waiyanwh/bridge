import type { StorageClassInfo } from '@/api'
import { ageColumn, nameColumn, TextOrDash } from '@/components/resource'
import { Badge } from '@/components/ui/badge'
import type { Column } from '@/components/ui/data-table'

/* How a storage class is listed. Storage classes belong to the cluster, so there is no namespace column. */

export const STORAGE_CLASS_NOUN = { one: 'storage class', other: 'storage classes' }
export const storageClassKey = (storageClass: StorageClassInfo) => storageClass.name
export const storageClassSearchText = (storageClass: StorageClassInfo) =>
    `${storageClass.name} ${storageClass.provisioner} ${storageClass.reclaimPolicy} ${storageClass.volumeBinding} ${storageClass.isDefault ? 'default' : ''}`
export const storageClassRowLabel = (storageClass: StorageClassInfo) =>
    `Open details for storage class ${storageClass.name}${storageClass.isDefault ? ', the default class' : ''}`

export const expansionLabel = (storageClass: StorageClassInfo) => (storageClass.allowExpansion ? 'Allowed' : 'Not allowed')

export const storageClassColumns: Column<StorageClassInfo>[] = [
    nameColumn<StorageClassInfo>({
        title: (storageClass) => (storageClass.isDefault ? `${storageClass.name} (default class)` : storageClass.name),
        render: (storageClass) => (
            <span className="inline-flex max-w-full min-w-0 items-center gap-2 align-middle">
                <span className="truncate">{storageClass.name}</span>
                {storageClass.isDefault ? (
                    <Badge variant="info" className="shrink-0 font-sans">Default</Badge>
                ) : null}
            </span>
        ),
    }),
    {
        key: 'provisioner',
        header: 'Provisioner',
        width: '26%',
        sortable: true,
        className: 'font-mono text-[0.8125rem] text-muted-foreground',
        title: (storageClass) => storageClass.provisioner || undefined,
        render: (storageClass) => <TextOrDash value={storageClass.provisioner} />,
    },
    {
        key: 'reclaimPolicy',
        header: 'Reclaim policy',
        width: '9.5rem',
        sortable: true,
        hideBelow: 'md',
        className: 'text-muted-foreground',
        title: (storageClass) => storageClass.reclaimPolicy || undefined,
        render: (storageClass) => <TextOrDash value={storageClass.reclaimPolicy} />,
    },
    {
        key: 'volumeBinding',
        header: 'Volume binding',
        width: '12.5rem',
        sortable: true,
        hideBelow: 'lg',
        className: 'text-muted-foreground',
        title: (storageClass) => storageClass.volumeBinding || undefined,
        render: (storageClass) => <TextOrDash value={storageClass.volumeBinding} />,
    },
    {
        key: 'allowExpansion',
        header: 'Expansion',
        width: '8rem',
        sortable: true,
        hideBelow: 'xl',
        sortingFn: (a, b) => Number(a.allowExpansion) - Number(b.allowExpansion),
        className: 'text-muted-foreground',
        title: (storageClass) => `Volume expansion: ${expansionLabel(storageClass).toLowerCase()}`,
        render: expansionLabel,
    },
    ageColumn<StorageClassInfo>(),
]
