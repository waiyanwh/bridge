import { CountCell, Dash, nameColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { Skeleton } from '@/components/ui/skeleton'
import { formatNumber } from '@/lib/format'
import { phaseTone } from '@/lib/status'
import type { Pod } from '@/types'

/*
 * How a namespace is listed. The namespaces endpoint returns names and nothing else, so the
 * counts beside each name are worked out from the cluster's pod list, which loads separately.
 */

export interface NamespaceRow {
    name: string
    /** Pods in the namespace, or `null` while the pod list is not available. */
    pods: number | null
    /** Pods whose status is a failure (crash loops, image pull errors, evictions). */
    failing: number | null
    /** Why the counts may be missing. */
    counts: 'ready' | 'loading' | 'unavailable'
}

export const NAMESPACE_NOUN = { one: 'namespace', other: 'namespaces' }
export const namespaceKey = (row: NamespaceRow) => row.name
export const namespaceSearchText = (row: NamespaceRow) => row.name
export const namespaceRowLabel = (row: NamespaceRow) => `Open namespace ${row.name}`
export const namespacePath = (name: string) => `/namespaces/${encodeURIComponent(name)}`

/** One row per namespace, with pod counts when `pods` has loaded. */
export function toNamespaceRows(
    names: string[],
    pods: Pod[] | undefined,
    podsFailed: boolean,
): NamespaceRow[] {
    const totals = new Map<string, { pods: number; failing: number }>()
    for (const pod of pods ?? []) {
        const entry = totals.get(pod.namespace) ?? { pods: 0, failing: 0 }
        entry.pods += 1
        if (phaseTone(pod.status) === 'danger') entry.failing += 1
        totals.set(pod.namespace, entry)
    }
    const counts: NamespaceRow['counts'] = pods ? 'ready' : podsFailed ? 'unavailable' : 'loading'
    return names.map((name) => ({
        name,
        pods: pods ? totals.get(name)?.pods ?? 0 : null,
        failing: pods ? totals.get(name)?.failing ?? 0 : null,
        counts,
    }))
}

function Count({ row, value, warn = false }: { row: NamespaceRow; value: number | null; warn?: boolean }) {
    // Same box as the number that replaces it, so the row does not move when the pods arrive.
    if (row.counts === 'loading') return <Skeleton className="ml-auto h-4 w-8" />
    if (value === null) return <Dash />
    if (warn) return <CountCell value={value} />
    return <span className={value === 0 ? 'tabular-nums text-muted-foreground' : 'tabular-nums'}>{formatNumber(value)}</span>
}

const UNAVAILABLE = "Bridge couldn't list the cluster's pods, so there is nothing to count."

export const namespaceColumns: Column<NamespaceRow>[] = [
    nameColumn<NamespaceRow>({
        title: (row) => row.name,
    }),
    {
        key: 'pods',
        header: 'Pods',
        width: '7rem',
        align: 'right',
        sortable: true,
        sortingFn: (a, b) => (a.pods ?? -1) - (b.pods ?? -1),
        title: (row) => (row.counts === 'unavailable' ? UNAVAILABLE : undefined),
        render: (row) => <Count row={row} value={row.pods} />,
    },
    {
        key: 'failing',
        header: 'Failing pods',
        width: '9rem',
        align: 'right',
        sortable: true,
        sortingFn: (a, b) => (a.failing ?? -1) - (b.failing ?? -1),
        title: (row) => (row.counts === 'unavailable' ? UNAVAILABLE : undefined),
        render: (row) => <Count row={row} value={row.failing} warn />,
    },
]
