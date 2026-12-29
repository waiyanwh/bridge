import { useMemo } from 'react'
import { Box, Server } from 'lucide-react'
import { POD_NOUN, PodDetailSheet, podColumnsAllNamespaces, podKey, podRowLabel, podSearchText } from '@/components/pods'
import { ResourceSheet, SheetSections, type ResourceSheetTab } from '@/components/resource'
import { DataTable, type Column } from '@/components/ui/data-table'
import { DetailItem, DetailList, DetailSection, KeyValueList } from '@/components/ui/detail'
import { Progress } from '@/components/ui/progress'
import { StatusDot } from '@/components/ui/status-dot'
import { useDetailSelection, usePods } from '@/hooks'
import { formatCount, formatNumber } from '@/lib/format'
import { usageTone } from '@/lib/status'
import type { NodeCondition, NodeInfo, NodeTaint, Pod } from '@/types'
import { USAGE_BAR } from './nodeColumns'
import { conditionTone, cpuUsage, formatCores, formatMemory, memoryUsage, nodeRoles, nodeStatus, podUsagePercent, taintText, type NodeUsage } from './nodeInfo'

interface NodeDetailSheetProps {
    node: NodeInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The node has left the cluster. */
    isGone?: boolean
}

const TAINT_NOUN = { one: 'taint', other: 'taints' }

export function NodeDetailSheet({ node, open, onOpenChange, isGone = false }: NodeDetailSheetProps) {
    if (!node) return null
    const status = nodeStatus(node)

    const tabs: ResourceSheetTab[] = [
        { value: 'overview', label: 'Overview', content: <NodeOverview node={node} /> },
        {
            value: 'pods',
            label: 'Pods',
            // Mounted only while the tab is shown, so the cluster-wide pod list is not requested before then.
            content: <NodePods nodeName={node.name} enabled={open && !isGone} isGone={isGone} />,
        },
    ]

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Node"
            icon={Server}
            name={node.name}
            status={<StatusDot tone={status.tone} label={status.label} />}
            yaml={{ resourceType: 'nodes' }}
            isGone={isGone}
            tabs={tabs}
        />
    )
}

function NodeOverview({ node }: { node: NodeInfo }) {
    const roles = nodeRoles(node)
    const podPercent = podUsagePercent(node)
    const cpu = cpuUsage(node)
    const memory = memoryUsage(node)

    return (
        <SheetSections>
            <DetailSection title="Details">
                <DetailList>
                    <DetailItem label="Roles">{roles.join(', ')}</DetailItem>
                    <DetailItem label="Scheduling">
                        {node.unschedulable ? 'Disabled: the node is cordoned and takes no new pods' : 'Enabled'}
                    </DetailItem>
                    <DetailItem label="Kubelet" mono>{node.version}</DetailItem>
                    <DetailItem label="Age">{node.age}</DetailItem>
                </DetailList>
            </DetailSection>

            <DetailSection title="Conditions">
                {node.conditions.length === 0 ? (
                    <p className="text-sm text-muted-foreground">The node reports no conditions.</p>
                ) : (
                    <ul className="divide-y rounded-lg border bg-surface">
                        {node.conditions.map((condition) => <ConditionRow key={condition.type} condition={condition} />)}
                    </ul>
                )}
            </DetailSection>

            <DetailSection title="Capacity">
                <DetailList>
                    <DetailItem label="CPU">
                        <Allocatable
                            allocatable={`${formatCores(node.cpuAllocatable)} cores`}
                            capacity={formatCores(node.cpuCapacity)}
                            reserved={`${formatCores(Math.max(0, node.cpuCapacity - node.cpuAllocatable))} cores`}
                        />
                        {cpu ? <Usage usage={cpu} label="Share of the CPU in use" /> : null}
                    </DetailItem>
                    <DetailItem label="Memory">
                        <Allocatable
                            allocatable={formatMemory(node.memoryAllocatable)}
                            capacity={formatMemory(node.memoryCapacity)}
                            reserved={formatMemory(Math.max(0, node.memoryCapacity - node.memoryAllocatable))}
                        />
                        {memory ? <Usage usage={memory} label="Share of the memory in use" /> : null}
                    </DetailItem>
                    <DetailItem label="Pods">
                        <div className="tabular-nums">
                            {node.podCount === undefined
                                ? `Count not available, ${formatNumber(node.podsAllocatable)} allowed`
                                : `${formatNumber(node.podCount)} of ${formatNumber(node.podsAllocatable)} allowed`}
                            {podPercent === null ? null : <span className="text-muted-foreground"> ({podPercent}%)</span>}
                        </div>
                        {podPercent === null ? null : <UsageBar percent={podPercent} label="Share of the pod limit in use" />}
                    </DetailItem>
                </DetailList>
                <p className="text-xs text-muted-foreground">
                    Allocatable is what pods can request; the rest is kept for the system.
                    {node.podCount === undefined ? null : ' Finished pods are not counted: they no longer take up room.'}
                    {cpu && memory ? null : ' Live usage is missing because metrics-server is not installed, has no figures for this node, or is not open to your access.'}
                </p>
            </DetailSection>

            <DetailSection title="System">
                <DetailList>
                    <DetailItem label="Operating system">{node.osImage}</DetailItem>
                    <DetailItem label="Architecture" mono>{node.architecture}</DetailItem>
                    <DetailItem label="Kernel" mono>{node.kernelVersion}</DetailItem>
                    <DetailItem label="Container runtime" mono>{node.containerRuntime}</DetailItem>
                </DetailList>
            </DetailSection>

            <DetailSection
                title="Taints"
                action={node.taints.length > 0
                    ? <span className="text-xs text-muted-foreground">{formatCount(node.taints.length, TAINT_NOUN)}</span>
                    : undefined}
            >
                <TaintList taints={node.taints} />
            </DetailSection>

            <DetailSection title="Labels">
                <KeyValueList entries={node.labels} />
            </DetailSection>

            <DetailSection title="Annotations">
                <KeyValueList entries={node.annotations} />
            </DetailSection>
        </SheetSections>
    )
}

function Allocatable({ allocatable, capacity, reserved }: { allocatable: string; capacity: string; reserved: string }) {
    return (
        <span className="tabular-nums">
            {allocatable} allocatable of {capacity}
            <span className="text-muted-foreground"> · {reserved} reserved for the system</span>
        </span>
    )
}

function UsageBar({ percent, label }: { percent: number; label: string }) {
    return (
        <Progress
            value={Math.min(100, percent)}
            label={label}
            className="mt-1.5 h-1.5 max-w-xs"
            indicatorClassName={USAGE_BAR[usageTone(percent)]}
        />
    )
}

/** What the node uses right now, under what it can provide. */
function Usage({ usage, label }: { usage: NodeUsage; label: string }) {
    return (
        <>
            <div className="mt-1 tabular-nums">
                {usage.text}
                <span className="text-muted-foreground"> ({usage.percent}%)</span>
            </div>
            <UsageBar percent={usage.percent} label={label} />
        </>
    )
}

function ConditionRow({ condition }: { condition: NodeCondition }) {
    return (
        <li className="px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-3">
                <span className="min-w-0 truncate text-sm font-medium" title={condition.type}>{condition.type}</span>
                <StatusDot tone={conditionTone(condition)} label={condition.status || 'Unknown'} className="shrink-0" />
            </div>
            {condition.reason || condition.message ? (
                <p className="mt-0.5 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {condition.reason ? <span className="font-mono">{condition.reason}</span> : null}
                    {condition.reason && condition.message ? ': ' : null}
                    {condition.message}
                </p>
            ) : null}
        </li>
    )
}

/**
 * Taints in kubectl notation, `key=value:Effect`. Looks like `KeyValueList`, which cannot be used
 * here: a node may carry the same key twice with different effects, and a taint may have no value.
 */
function TaintList({ taints }: { taints: NodeTaint[] }) {
    if (taints.length === 0) {
        return <p className="text-sm text-muted-foreground">None: any pod may be scheduled here.</p>
    }
    return (
        <ul className="flex flex-wrap gap-1.5">
            {taints.map((taint) => (
                <li
                    key={`${taint.key}:${taint.effect}`}
                    title={taintText(taint)}
                    className="max-w-full rounded-md border bg-muted/50 px-2 py-0.5 font-mono text-xs [overflow-wrap:anywhere] sm:truncate"
                >
                    <span className="text-muted-foreground">{taint.key}</span>
                    <span className="text-foreground">{taint.value ? `=${taint.value}` : ''}:{taint.effect}</span>
                </li>
            ))}
        </ul>
    )
}

// The node column would repeat the same name on every row. A sheet is narrower than a page, so the
// count and the age give way one tier earlier and the namespace gets a larger share.
const NODE_POD_COLUMNS = podColumnsAllNamespaces
    .filter((column) => column.key !== 'node')
    .map((column): Column<Pod> => {
        if (column.key === 'restarts' || column.key === 'age') return { ...column, hideBelow: 'md' }
        if (column.key === 'namespace') return { ...column, width: '23%' }
        return column
    })

interface NodePodsProps {
    nodeName: string
    enabled: boolean
    isGone: boolean
}

function NodePods({ nodeName, enabled, isGone }: NodePodsProps) {
    // Pods are listed per namespace by the API; the pods of one node are picked out of the cluster-wide list.
    const query = usePods('', { enabled })
    const all = query.data?.pods
    const pods = useMemo(() => all?.filter((pod) => pod.node === nodeName), [all, nodeName])
    const selection = useDetailSelection(pods, podKey)

    // Never loaded and nothing left to ask for: a skeleton would wait forever.
    if (isGone && pods === undefined) {
        return <p className="text-sm text-muted-foreground">The node left the cluster before its pods were loaded.</p>
    }

    return (
        <>
            <DataTable
                data={pods}
                query={query}
                columns={NODE_POD_COLUMNS}
                keyExtractor={podKey}
                itemName={POD_NOUN}
                searchValue={podSearchText}
                searchPlaceholder="Search pods on this node…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={podRowLabel}
                empty={{
                    icon: Box,
                    title: 'No pods on this node',
                    description: 'Nothing is scheduled here right now.',
                }}
            />
            {/* Opens over the node's sheet; closing it leads back to this list. */}
            <PodDetailSheet
                pod={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
