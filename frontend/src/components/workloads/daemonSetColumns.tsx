import type { DaemonSetInfo } from '@/api'
import { ageColumn, ImagesCell, nameColumn, ReplicasCell, withNamespaceColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'

/* How a daemon set is listed, shared by every table of daemon sets. */

export const DAEMON_SET_NOUN = { one: 'daemon set', other: 'daemon sets' }
export const daemonSetKey = (daemonSet: DaemonSetInfo) => `${daemonSet.namespace}/${daemonSet.name}`
export const daemonSetSearchText = (daemonSet: DaemonSetInfo) =>
    `${daemonSet.name} ${daemonSet.namespace} ${daemonSet.images.join(' ')}`
export const daemonSetRowLabel = (daemonSet: DaemonSetInfo) => `Open details for daemon set ${daemonSet.name}`

/** Nodes still without a ready pod; sorting by it brings the daemon sets that need attention to the top. */
const missingPods = (daemonSet: DaemonSetInfo) => daemonSet.desired - daemonSet.ready

export const daemonSetColumns: Column<DaemonSetInfo>[] = [
    nameColumn<DaemonSetInfo>(),
    {
        // A daemon set has no replica count: it wants one pod on every node it applies to.
        key: 'ready',
        header: 'Ready',
        width: '7rem',
        sortable: true,
        sortingFn: (a, b) => missingPods(b) - missingPods(a) || a.desired - b.desired,
        title: (daemonSet) => `${daemonSet.ready} of ${daemonSet.desired} pods ready`,
        render: (daemonSet) => <ReplicasCell ready={daemonSet.ready} desired={daemonSet.desired} />,
    },
    {
        key: 'images',
        header: 'Images',
        width: '34%',
        hideBelow: 'sm',
        render: (daemonSet) => <ImagesCell images={daemonSet.images} />,
    },
    ageColumn<DaemonSetInfo>(),
]

/**
 * With Namespace added, the images leave earlier: below 920px they would squeeze the name down
 * to a few characters.
 */
export const daemonSetColumnsAllNamespaces = withNamespaceColumn(
    daemonSetColumns.map((column): Column<DaemonSetInfo> => (column.key === 'images' ? { ...column, hideBelow: 'lg' } : column)),
)
