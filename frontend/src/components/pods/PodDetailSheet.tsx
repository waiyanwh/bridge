import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Box, TerminalSquare } from 'lucide-react'
import { ResourceEvents } from '@/components/events'
import { PodLogs } from '@/components/logs'
import { GuardedButton } from '@/components/protection/GuardedButton'
import { QueryBoundary, ResourceSheet, SheetSections, type ResourceSheetTab } from '@/components/resource'
import { DetailItem, DetailList, DetailSection, KeyValueList } from '@/components/ui/detail'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/ui/state'
import { StatusDot } from '@/components/ui/status-dot'
import { useProtectionGate } from '@/context/ProtectionContext'
import { usePodDetail } from '@/hooks'
import { formatCount, formatDateTime, formatNumber } from '@/lib/format'
import { phaseTone } from '@/lib/status'
import type { ContainerInfo, Pod, PodDetail } from '@/types'
import { PodScheduling } from './PodScheduling'

// The terminal emulator is large and most visits never open the tab: load it with the tab.
const Terminal = lazy(() => import('./Terminal').then((module) => ({ default: module.Terminal })))

interface PodDetailSheetProps {
    pod: Pod | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The pod has left the list: deleted, or replaced by a new one. */
    isGone?: boolean
}

const RESTART_NOUN = { one: 'restart', other: 'restarts' }

export function PodDetailSheet({ pod, open, onOpenChange, isGone = false }: PodDetailSheetProps) {
    const namespace = pod?.namespace ?? ''
    const name = pod?.name ?? ''
    // Keep asking while the pod exists; once it is gone the last answer is all there is.
    const detail = usePodDetail(namespace, name, open && Boolean(pod) && !isGone)

    // Logs and the terminal wait for the first answer about the pod, to know its containers. From
    // then on they stay up for as long as this pod is shown, whatever becomes of later requests:
    // taking them down would drop the log and end the shell.
    const identity = `${namespace}/${name}`
    const [streamsFor, setStreamsFor] = useState<string | null>(null)
    if (pod && !detail.isPending && streamsFor !== identity) setStreamsFor(identity)

    if (!pod) return null

    const canStream = streamsFor === identity
    const containers = detail.data?.containers.map((container) => container.name)
    const streamPlaceholder = <Skeleton className="m-3 h-40" aria-label="Loading containers" />

    const tabs: ResourceSheetTab[] = [
        {
            value: 'overview',
            label: 'Overview',
            content: (
                <QueryBoundary query={detail} what="pod details">
                    {(data) => <PodOverview pod={data} />}
                </QueryBoundary>
            ),
        },
        {
            value: 'scheduling',
            label: 'Scheduling',
            content: (
                <QueryBoundary query={detail} what="scheduling details">
                    {(data) => <SheetSections><PodScheduling pod={data} /></SheetSections>}
                </QueryBoundary>
            ),
        },
        {
            value: 'events',
            label: 'Events',
            content: <ResourceEvents namespace={pod.namespace} kind="Pod" name={pod.name} />,
        },
        {
            value: 'logs',
            label: 'Logs',
            flush: true,
            content: !canStream
                ? streamPlaceholder
                : <PodLogs key={identity} namespace={pod.namespace} podName={pod.name} containers={containers} />,
        },
        {
            value: 'terminal',
            label: 'Terminal',
            flush: true,
            content: !canStream
                ? streamPlaceholder
                : (
                    <ShellGate key={identity}>
                        <Suspense fallback={streamPlaceholder}>
                            <Terminal namespace={pod.namespace} podName={pod.name} containers={containers} />
                        </Suspense>
                    </ShellGate>
                ),
        },
    ]

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Pod"
            icon={Box}
            name={pod.name}
            namespace={pod.namespace}
            status={<StatusDot tone={phaseTone(pod.status)} label={pod.status} />}
            yaml={{ resourceType: 'pods' }}
            isGone={isGone}
            tabs={tabs}
        />
    )
}

/**
 * Opens no shell in a locked cluster. After unlocking, the user opens it with the button: unlocking alone
 * starts nothing. A shell that is open stays open when the cluster is locked again.
 */
function ShellGate({ children }: { children: ReactNode }) {
    const { locked } = useProtectionGate()
    const [opened, setOpened] = useState(!locked)
    if (opened) return <>{children}</>
    return (
        <EmptyState
            icon={TerminalSquare}
            title={locked ? 'This cluster is protected' : 'The cluster is unlocked'}
            description={locked
                ? 'A shell can change anything in the container and in the cluster. Unlock the cluster to open one. Logs and events work without unlocking.'
                : 'You can open a shell in this pod now.'}
            action={
                <GuardedButton icon={TerminalSquare} variant="outline" size="sm" onClick={() => setOpened(true)}>
                    Open shell
                </GuardedButton>
            }
        />
    )
}

function PodOverview({ pod }: { pod: PodDetail }) {
    return (
        <SheetSections>
            <DetailSection title="Details">
                <DetailList>
                    <DetailItem label="Node" mono>{pod.node}</DetailItem>
                    <DetailItem label="Pod IP" mono>{pod.ip}</DetailItem>
                    <DetailItem label="Restarts">
                        <span className={pod.restarts > 0 ? 'font-medium text-status-warning' : undefined}>{formatNumber(pod.restarts)}</span>
                    </DetailItem>
                    <DetailItem label="Age">{pod.age}</DetailItem>
                    <DetailItem label="Created">{formatDateTime(pod.createdAt)}</DetailItem>
                </DetailList>
            </DetailSection>

            <DetailSection title={`Containers (${pod.containers.length})`}>
                <ul className="space-y-2">
                    {pod.containers.map((container) => <ContainerCard key={container.name} container={container} />)}
                </ul>
            </DetailSection>

            <DetailSection title="Labels">
                <KeyValueList entries={pod.labels} />
            </DetailSection>

            <DetailSection title="Annotations">
                <KeyValueList entries={pod.annotations} />
            </DetailSection>
        </SheetSections>
    )
}

function ContainerCard({ container }: { container: ContainerInfo }) {
    return (
        <li className="rounded-md border bg-surface px-3 py-2.5">
            <div className="flex items-center justify-between gap-3">
                <span className="min-w-0 truncate font-mono text-[0.8125rem] font-medium" title={container.name}>
                    {container.name}
                </span>
                <StatusDot tone={container.ready ? 'success' : phaseTone(container.state)} label={container.state} className="shrink-0" />
            </div>
            <p className="mt-1 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{container.image}</p>
            {container.restartCount > 0 ? (
                <p className="mt-1 text-xs text-status-warning">{formatCount(container.restartCount, RESTART_NOUN)}</p>
            ) : null}
        </li>
    )
}
