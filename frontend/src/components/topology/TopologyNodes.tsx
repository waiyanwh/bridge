import { createContext, memo, useContext } from 'react'
import { Box, ChevronDown, ChevronUp, Globe, Layers, Loader2, Network, type LucideIcon } from 'lucide-react'
import { Handle, Position, type NodeProps } from 'reactflow'
import { StatusDot } from '@/components/ui/status-dot'
import { formatNumber } from '@/lib/format'
import type { StatusTone } from '@/lib/status'
import { cn } from '@/lib/utils'
import {
    deploymentStatus,
    POD_PAGE,
    podGroupView,
    type DeploymentNode,
    type IngressNode,
    type PodGroupNode,
    type ResourceKind,
    type ServiceNode,
    type TopologyPod,
} from './model'

/** A resource on the map that has a detail sheet. `id` is what the map highlights. */
export interface TopologyTarget {
    id: string
    kind: ResourceKind
    name: string
}

export interface TopologyActions {
    /** The resource whose details are open. */
    activeId: string | null
    /** The resource that was clicked and is still being looked up. */
    pendingId: string | null
    open: (target: TopologyTarget) => void
    /** Lists `count` pods of a large pod group; 0 folds it back into a summary. */
    showPods: (groupId: string, count: number) => void
}

export const TopologyActionsContext = createContext<TopologyActions>({
    activeId: null,
    pendingId: null,
    open: () => {},
    showPods: () => {},
})

interface KindMeta {
    /** As in "Open details for <label> <name>". */
    label: string
    noun: { one: string; other: string }
    icon: LucideIcon
    /** One series colour per kind, the same in the nodes, the legend and the overview. */
    color: string
    token: string
}

export const KIND_META: Record<ResourceKind, KindMeta> = {
    ingress: { label: 'Ingress', noun: { one: 'ingress', other: 'ingresses' }, icon: Globe, color: 'text-series-1', token: '--series-1' },
    service: { label: 'Service', noun: { one: 'service', other: 'services' }, icon: Network, color: 'text-series-2', token: '--series-2' },
    deployment: { label: 'Deployment', noun: { one: 'deployment', other: 'deployments' }, icon: Layers, color: 'text-series-5', token: '--series-5' },
    pod: { label: 'Pod', noun: { one: 'pod', other: 'pods' }, icon: Box, color: 'text-series-4', token: '--series-4' },
}

const KIND_BAR: Record<ResourceKind, string> = {
    ingress: 'bg-series-1',
    service: 'bg-series-2',
    deployment: 'bg-series-5',
    pod: 'bg-series-4',
}

// React Flow turns pointer events off on nodes that can be neither dragged nor selected; the cards take them back.
const CARD = 'pointer-events-auto relative h-full w-full overflow-hidden rounded-lg border bg-card text-left text-card-foreground'
const KIND_LINE = 'flex h-4 items-center gap-1.5 text-[0.6875rem] font-medium uppercase leading-4 tracking-wide text-muted-foreground'

function KindBar({ kind }: { kind: ResourceKind }) {
    return <span className={cn('absolute inset-y-0 left-0 w-[3px]', KIND_BAR[kind])} aria-hidden="true" />
}

function Anchor({ type }: { type: 'source' | 'target' }) {
    return <Handle type={type} position={type === 'source' ? Position.Right : Position.Left} isConnectable={false} />
}

const TONE_DOT: Record<StatusTone, string> = {
    success: 'bg-status-success',
    warning: 'bg-status-warning',
    danger: 'bg-status-danger',
    info: 'bg-status-info',
    neutral: 'bg-status-neutral',
}

type ResourceNodeModel = IngressNode | ServiceNode | DeploymentNode

function ResourceDetail({ node }: { node: ResourceNodeModel }) {
    if (node.type === 'deployment') {
        const status = deploymentStatus(node)
        return <StatusDot tone={status.tone} label={status.label} />
    }
    if (node.type === 'ingress') {
        const [first, ...rest] = node.hosts
        return (
            <span className="block truncate text-xs leading-5 text-muted-foreground">
                {first ? `${first}${rest.length > 0 ? ` +${rest.length}` : ''}` : 'All hosts'}
            </span>
        )
    }
    if (node.missing) return <StatusDot tone="danger" label="Not found" />
    if (node.unverified) return <StatusDot tone="neutral" label="Not available" />
    if (node.hasSelector && node.podCount === 0) return <StatusDot tone="warning" label="No matching pods" />
    return (
        <span className="block truncate text-xs leading-5 text-muted-foreground">
            {[node.serviceType, node.ports.join(', ')].filter(Boolean).join(' · ') || 'Service'}
        </span>
    )
}

function resourceTitle(node: ResourceNodeModel): string {
    if (node.type === 'ingress') return node.hosts.length > 0 ? `${node.name}\n${node.hosts.join('\n')}` : node.name
    if (node.type === 'deployment') return node.name
    if (node.missing) return `${node.name}\nAn ingress routes to this service, but Bridge found no service with this name in the namespace.`
    if (node.unverified) return `${node.name}\nAn ingress routes to this service. Bridge could not list services, so it cannot tell whether it exists.`
    if (node.hasSelector && node.podCount === 0) return `${node.name}\nThe service's selector matches none of the pods in this namespace.`
    return [node.name, [node.serviceType, node.ports.join(', ')].filter(Boolean).join(' · ')].filter(Boolean).join('\n')
}

/** An ingress, a service or a deployment: one button that opens its details. */
export const ResourceNode = memo(function ResourceNode({ data }: NodeProps<{ node: ResourceNodeModel }>) {
    const { node } = data
    const { activeId, pendingId, open } = useContext(TopologyActionsContext)
    const meta = KIND_META[node.type]
    const Icon = meta.icon
    const pending = pendingId === node.id

    const body = (
        <>
            <KindBar kind={node.type} />
            <span className={KIND_LINE}>
                <Icon className={cn('h-3.5 w-3.5 shrink-0', meta.color)} aria-hidden="true" />
                {meta.label}
                {pending ? <Loader2 className="ml-auto h-3.5 w-3.5 shrink-0 animate-spin" aria-hidden="true" /> : null}
            </span>
            <span className="block truncate font-mono text-[0.8125rem] font-medium leading-5">{node.name}</span>
            <span className="flex h-5 min-w-0 items-center"><ResourceDetail node={node} /></span>
        </>
    )
    const layout = 'flex flex-col justify-center gap-0.5 pl-3.5 pr-3'

    return (
        <>
            {node.type !== 'ingress' ? <Anchor type="target" /> : null}
            {node.type === 'service' && (node.missing || node.unverified) ? (
                // Nothing to open: the service does not exist, or Bridge cannot see it. The dashed outline sets it apart from real ones.
                <div className={cn(CARD, layout, 'border-dashed', node.missing && 'border-status-danger/60')} title={resourceTitle(node)}>
                    {body}
                </div>
            ) : (
                <button
                    type="button"
                    title={resourceTitle(node)}
                    aria-label={`Open details for ${meta.label.toLowerCase()} ${node.name}`}
                    aria-busy={pending || undefined}
                    data-state={activeId === node.id ? 'selected' : undefined}
                    onClick={() => open({ id: node.id, kind: node.type, name: node.name })}
                    className={cn(
                        CARD,
                        layout,
                        'transition-colors hover:border-muted-foreground/50 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background data-[state=selected]:border-primary data-[state=selected]:bg-accent/60',
                    )}
                >
                    {body}
                </button>
            )}
            <Anchor type="source" />
        </>
    )
})

/** Pod names share a long prefix and differ at the end, so the end stays visible when the name is cut. */
function PodName({ name }: { name: string }) {
    const split = name.length > 16 ? name.length - 6 : name.length
    return (
        <span className="flex min-w-0 flex-1 font-mono text-xs">
            <span className="truncate">{name.slice(0, split)}</span>
            {split < name.length ? <span className="shrink-0">{name.slice(split)}</span> : null}
        </span>
    )
}

// The layout reserves exactly this height per row: GROUP_ROW, or GROUP_ROW_TOUCH on touch screens.
const ROW = 'flex h-7 w-full min-w-0 items-center gap-2 rounded px-2 [@media(pointer:coarse)]:h-11'
const ROW_BUTTON = cn(
    ROW,
    'text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
)

function PodRow({ pod }: { pod: TopologyPod }) {
    const { activeId, pendingId, open } = useContext(TopologyActionsContext)
    const pending = pendingId === pod.id
    return (
        <li>
            <button
                type="button"
                title={`${pod.name}\n${pod.status}`}
                aria-label={`Open details for pod ${pod.name}, ${pod.status}`}
                aria-busy={pending || undefined}
                data-state={activeId === pod.id ? 'selected' : undefined}
                onClick={() => open({ id: pod.id, kind: 'pod', name: pod.name })}
                className={cn(ROW_BUTTON, 'data-[state=selected]:bg-accent')}
            >
                {pending
                    ? <Loader2 className="h-2.5 w-2.5 shrink-0 animate-spin" aria-hidden="true" />
                    : <span className={cn('h-2 w-2 shrink-0 rounded-full', TONE_DOT[pod.tone])} aria-hidden="true" />}
                <PodName name={pod.name} />
                <span className="max-w-[45%] shrink-0 truncate text-[0.6875rem] text-muted-foreground">{pod.status}</span>
            </button>
        </li>
    )
}

function podGroupTitle(node: PodGroupNode): string | undefined {
    if (node.hasParents) return undefined
    return node.parentsKnown
        ? 'No service selects these pods and no deployment owns them.'
        : 'Bridge could not list everything that may select or own these pods.'
}

/** The pods that share the same services and deployment, as one node. */
export const PodGroup = memo(function PodGroup({ data }: NodeProps<{ node: PodGroupNode; shown: number }>) {
    const { node, shown } = data
    const { showPods } = useContext(TopologyActionsContext)
    const view = podGroupView(node, shown)
    const total = node.pods.length
    const Icon = KIND_META.pod.icon

    return (
        <>
            {node.hasParents ? <Anchor type="target" /> : null}
            <div className={CARD}>
                <KindBar kind="pod" />
                <div
                    className={cn(KIND_LINE, 'h-10 pl-3.5 pr-3')}
                    title={podGroupTitle(node)}
                >
                    <Icon className={cn('h-3.5 w-3.5 shrink-0', KIND_META.pod.color)} aria-hidden="true" />
                    {total === 1 ? 'Pod' : 'Pods'}
                    {total > 1 ? <span className="ml-auto tabular-nums">{formatNumber(total)}</span> : null}
                </div>
                <ul className="pl-2 pr-1.5">
                    {view.summary.map((entry) => (
                        <li key={entry.status} className={ROW}>
                            <StatusDot tone={entry.tone} label={`${formatNumber(entry.count)} ${entry.status}`} />
                        </li>
                    ))}
                    {view.pods.map((pod) => <PodRow key={pod.id} pod={pod} />)}
                    {view.toggle === 'open' && view.remaining > 0 ? (
                        <li>
                            <button
                                type="button"
                                onClick={() => showPods(node.id, view.pods.length + POD_PAGE)}
                                className={cn(ROW_BUTTON, 'text-xs text-muted-foreground hover:text-foreground')}
                            >
                                Show {formatNumber(Math.min(POD_PAGE, view.remaining))} more
                                <span className="ml-auto tabular-nums">{formatNumber(view.remaining)} not shown</span>
                            </button>
                        </li>
                    ) : null}
                    {view.toggle ? (
                        <li>
                            <button
                                type="button"
                                aria-expanded={view.toggle === 'open'}
                                onClick={() => showPods(node.id, view.toggle === 'open' ? 0 : POD_PAGE)}
                                className={cn(ROW_BUTTON, 'text-xs font-medium text-muted-foreground hover:text-foreground')}
                            >
                                {view.toggle === 'open'
                                    ? <ChevronUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                    : <ChevronDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                                {view.toggle === 'open' ? 'Show summary' : 'List pods'}
                            </button>
                        </li>
                    ) : null}
                </ul>
            </div>
        </>
    )
})

export const TOPOLOGY_NODE_TYPES = { resource: ResourceNode, pods: PodGroup }
