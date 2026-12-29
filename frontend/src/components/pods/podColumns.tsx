import { ageColumn, CountCell, nameColumn, TextOrDash, withNamespaceColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { StatusDot } from '@/components/ui/status-dot'
import { phaseTone } from '@/lib/status'
import type { Pod } from '@/types'

/*
 * How a pod is listed, shared by every table of pods. These are module constants on purpose:
 * the table memoises its rows on the column array.
 */

export const POD_NOUN = { one: 'pod', other: 'pods' }
export const podKey = (pod: Pod) => `${pod.namespace}/${pod.name}`
export const podSearchText = (pod: Pod) => `${pod.name} ${pod.namespace} ${pod.status} ${pod.node} ${pod.ip}`
export const podRowLabel = (pod: Pod) => `Open details for pod ${pod.name}`

export const podColumns: Column<Pod>[] = [
    nameColumn<Pod>(),
    {
        key: 'status',
        header: 'Status',
        width: '11rem',
        sortable: true,
        title: (pod) => pod.status,
        render: (pod) => <StatusDot tone={phaseTone(pod.status)} label={pod.status} />,
    },
    {
        key: 'restarts',
        header: 'Restarts',
        width: '7rem',
        align: 'right',
        sortable: true,
        render: (pod) => <CountCell value={pod.restarts} />,
    },
    {
        key: 'node',
        header: 'Node',
        width: '18%',
        sortable: true,
        // Any earlier and it is cut to `ip-10-123-4…` while taking the space that tells pod names apart.
        hideBelow: 'lg',
        className: 'text-muted-foreground',
        title: (pod) => pod.node,
        render: (pod) => <TextOrDash value={pod.node} />,
    },
    {
        key: 'ip',
        header: 'IP',
        width: '8.5rem',
        sortable: true,
        hideBelow: 'xl',
        mobileHidden: true,
        className: 'font-mono text-[0.8125rem] text-muted-foreground',
        title: (pod) => pod.ip,
        render: (pod) => <TextOrDash value={pod.ip} />,
    },
    {
        key: 'priorityClassName',
        header: 'Priority class',
        width: '11rem',
        sortable: true,
        hideBelow: 'xl',
        mobileHidden: true,
        // Ordered by the numeric priority the class stands for, not by its name.
        sortingFn: (a, b) => (a.priority ?? 0) - (b.priority ?? 0),
        className: 'text-muted-foreground',
        title: (pod) => (pod.priorityClassName ? `${pod.priorityClassName} (priority ${pod.priority ?? 0})` : undefined),
        render: (pod) => <TextOrDash value={pod.priorityClassName} />,
    },
    ageColumn<Pod>(),
]

/** The same columns with Namespace added, for lists that span namespaces. */
export const podColumnsAllNamespaces = withNamespaceColumn(
    // Restarts gives way first on a narrow table, so the pod name stays readable next to Namespace and Status.
    podColumns.map((column): Column<Pod> => (column.key === 'restarts' ? { ...column, hideBelow: 'lg' } : column)),
)
