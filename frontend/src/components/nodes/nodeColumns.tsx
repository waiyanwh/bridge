import { ageColumn, nameColumn, TextOrDash } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { Progress } from '@/components/ui/progress'
import { StatusDot } from '@/components/ui/status-dot'
import { formatNumber } from '@/lib/format'
import { usageTone, type StatusTone } from '@/lib/status'
import type { NodeInfo } from '@/types'
import { formatCores, formatMemory, nodeRoles, nodeStatus, podUsagePercent } from './nodeInfo'

/*
 * How a node is listed. Module constants on purpose: the table memoises its rows on the column array.
 */

export const NODE_NOUN = { one: 'node', other: 'nodes' }
export const nodeKey = (node: NodeInfo) => node.name
export const nodeSearchText = (node: NodeInfo) =>
    // kubectl's word for a cordoned node finds it too.
    `${node.name} ${nodeStatus(node).label} ${node.unschedulable ? 'SchedulingDisabled' : ''} ${nodeRoles(node).join(' ')} ${node.version} ${node.architecture} ${node.osImage}`
export const nodeRowLabel = (node: NodeInfo) => `Open details for node ${node.name}`

/** Bar colour for a usage tone. */
export const USAGE_BAR: Record<StatusTone, string> = {
    success: 'bg-status-success',
    warning: 'bg-status-warning',
    danger: 'bg-status-danger',
    info: 'bg-status-info',
    neutral: 'bg-status-neutral',
}

/** Problems first: not ready, then unknown or cordoned, then healthy. */
const STATUS_ORDER: Record<StatusTone, number> = { danger: 0, warning: 1, info: 2, neutral: 3, success: 4 }

function PodsCell({ node }: { node: NodeInfo }) {
    if (node.podCount === undefined) return <span className="text-muted-foreground">Not available</span>
    const percent = podUsagePercent(node)
    if (percent === null) return <span className="tabular-nums">{formatNumber(node.podCount)}</span>
    return (
        <span className="flex items-center justify-end gap-2.5">
            <Progress
                value={percent}
                label={`Share of the pod limit in use on ${node.name}`}
                className="hidden h-1.5 w-12 shrink-0 sm:block"
                indicatorClassName={USAGE_BAR[usageTone(percent)]}
            />
            <span className="tabular-nums">
                {formatNumber(node.podCount)}
                <span className="text-muted-foreground"> / {formatNumber(node.podsAllocatable)}</span>
            </span>
        </span>
    )
}

// Node names are long and often differ only near the end, so the other columns give way early.
export const nodeColumns: Column<NodeInfo>[] = [
    nameColumn<NodeInfo>(),
    {
        key: 'status',
        header: 'Status',
        // Fits "NotReady, cordoned".
        width: '12rem',
        sortable: true,
        sortingFn: (a, b) => {
            const left = nodeStatus(a)
            const right = nodeStatus(b)
            return STATUS_ORDER[left.tone] - STATUS_ORDER[right.tone] || left.label.localeCompare(right.label)
        },
        title: (node) => nodeStatus(node).label,
        render: (node) => {
            const status = nodeStatus(node)
            return <StatusDot tone={status.tone} label={status.label} />
        },
    },
    {
        key: 'role',
        header: 'Roles',
        width: '8rem',
        sortable: true,
        hideBelow: 'xl',
        sortingFn: (a, b) => nodeRoles(a).join(',').localeCompare(nodeRoles(b).join(',')),
        className: 'text-muted-foreground',
        title: (node) => nodeRoles(node).join(', '),
        render: (node) => <TextOrDash value={nodeRoles(node).join(', ')} />,
    },
    {
        key: 'version',
        header: 'Version',
        width: '11rem',
        sortable: true,
        hideBelow: 'xl',
        className: 'font-mono text-[0.8125rem] text-muted-foreground',
        title: (node) => node.version,
        render: (node) => <TextOrDash value={node.version} />,
    },
    {
        key: 'cpuAllocatable',
        header: 'CPU',
        width: '6.5rem',
        align: 'right',
        sortable: true,
        hideBelow: 'lg',
        title: (node) => `${formatCores(node.cpuAllocatable)} of ${formatCores(node.cpuCapacity)} cores allocatable`,
        render: (node) => (
            <span className="tabular-nums">
                {formatCores(node.cpuAllocatable)}
                <span className="text-muted-foreground"> cores</span>
            </span>
        ),
    },
    {
        key: 'memoryAllocatable',
        header: 'Memory',
        width: '7.5rem',
        align: 'right',
        sortable: true,
        hideBelow: 'lg',
        title: (node) => `${formatMemory(node.memoryAllocatable)} of ${formatMemory(node.memoryCapacity)} allocatable`,
        render: (node) => <span className="tabular-nums">{formatMemory(node.memoryAllocatable)}</span>,
    },
    {
        key: 'podCount',
        header: 'Pods',
        width: '10rem',
        align: 'right',
        sortable: true,
        hideBelow: 'md',
        title: (node) => {
            if (node.podCount === undefined) return 'Bridge could not list the pods of this cluster'
            const percent = podUsagePercent(node)
            return percent === null
                ? undefined
                : `${formatNumber(node.podCount)} of ${formatNumber(node.podsAllocatable)} pods allowed on this node (${percent}%), not counting finished pods`
        },
        render: (node) => <PodsCell node={node} />,
    },
    ageColumn<NodeInfo>(),
]
