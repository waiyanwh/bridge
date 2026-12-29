import type { StatefulSetInfo } from '@/api'
import { ageColumn, ImagesCell, nameColumn, ReplicasCell, withNamespaceColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'

/* How a stateful set is listed, shared by every table of stateful sets. */

export const STATEFUL_SET_NOUN = { one: 'stateful set', other: 'stateful sets' }
export const statefulSetKey = (statefulSet: StatefulSetInfo) => `${statefulSet.namespace}/${statefulSet.name}`
export const statefulSetSearchText = (statefulSet: StatefulSetInfo) =>
    `${statefulSet.name} ${statefulSet.namespace} ${statefulSet.images.join(' ')}`
export const statefulSetRowLabel = (statefulSet: StatefulSetInfo) => `Open details for stateful set ${statefulSet.name}`

/** Replicas still missing; sorting by it brings the stateful sets that need attention to the top. */
const missingReplicas = (statefulSet: StatefulSetInfo) => statefulSet.desiredCount - statefulSet.readyCount

export const statefulSetColumns: Column<StatefulSetInfo>[] = [
    nameColumn<StatefulSetInfo>(),
    {
        key: 'ready',
        header: 'Ready',
        width: '7rem',
        sortable: true,
        sortingFn: (a, b) => missingReplicas(b) - missingReplicas(a) || a.desiredCount - b.desiredCount,
        title: (statefulSet) => `${statefulSet.readyCount} of ${statefulSet.desiredCount} replicas ready`,
        render: (statefulSet) => <ReplicasCell ready={statefulSet.readyCount} desired={statefulSet.desiredCount} />,
    },
    {
        key: 'images',
        header: 'Images',
        width: '34%',
        hideBelow: 'sm',
        render: (statefulSet) => <ImagesCell images={statefulSet.images} />,
    },
    ageColumn<StatefulSetInfo>(),
]

/**
 * With Namespace added, the images leave earlier: below 920px they would squeeze the name down
 * to a few characters.
 */
export const statefulSetColumnsAllNamespaces = withNamespaceColumn(
    statefulSetColumns.map((column): Column<StatefulSetInfo> => (column.key === 'images' ? { ...column, hideBelow: 'lg' } : column)),
)
