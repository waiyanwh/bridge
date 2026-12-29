import { useCallback, useState } from 'react'
import { Workflow } from 'lucide-react'
import {
    KIND_META,
    TopologyMap,
    TopologySheets,
    unavailableNotice,
    type ResourceKind,
    type TopologyOpenOutcome,
    type TopologyTarget,
} from '@/components/topology'
import { Button } from '@/components/ui/button'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState, InlineAlert, StaleNotice } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import { useActiveNamespace, useNamespaces, useTopology } from '@/hooks'

/**
 * The map fills the window below the page header, and stays tall enough to use on a short one. On a
 * phone the header is taller; a map that ran past the window's edge would catch the finger that tries to scroll to it.
 */
const FRAME = 'h-[calc(100dvh-15rem)] min-h-[26rem] sm:h-[calc(100dvh-12rem)] lg:h-[calc(100dvh-10.75rem)]'
/** Namespaces offered as shortcuts while "all namespaces" is selected. */
const SHORTCUTS = 6

export function TopologyPage() {
    const { namespace, isAll } = useActiveNamespace()
    // The topology API draws one namespace. With "all namespaces" selected nothing is requested.
    const query = useTopology(isAll ? '' : namespace, !isAll)

    return (
        <>
            <PageHeader
                title="Topology"
                description={isAll
                    ? 'How ingresses, services, deployments and pods connect, one namespace at a time.'
                    // Without the namespace's name: a long one would wrap and push the map past the window's edge.
                    : 'How ingresses, services, deployments and pods connect in this namespace.'}
                actions={isAll ? undefined : <RefreshButton onRefresh={() => query.refetch()} />}
            />
            {isAll ? <ChooseNamespace /> : <NamespaceTopology key={namespace} namespace={namespace} query={query} />}
        </>
    )
}

function ChooseNamespace() {
    const { setNamespace } = useActiveNamespace()
    const namespaces = useNamespaces().data?.namespaces ?? []
    const offered = namespaces.filter((name) => !name.startsWith('kube-')).slice(0, SHORTCUTS)

    return (
        <div className="rounded-lg border bg-surface">
            <EmptyState
                icon={Workflow}
                title="Choose a namespace to see its map"
                description="The map shows one namespace at a time: lines never cross from one namespace to another. Pick one here or in the namespace menu at the top."
                action={offered.length > 0 ? offered.map((name) => (
                    <Button key={name} variant="outline" size="sm" className="max-w-full" title={name} onClick={() => setNamespace(name)}>
                        <span className="truncate font-mono text-xs">{name}</span>
                    </Button>
                )) : undefined}
            />
        </div>
    )
}

interface NamespaceTopologyProps {
    namespace: string
    query: ReturnType<typeof useTopology>
}

function NamespaceTopology({ namespace, query }: NamespaceTopologyProps) {
    const [kinds, setKinds] = useState<ReadonlySet<ResourceKind>>(() => new Set())
    const [request, setRequest] = useState<TopologyTarget | null>(null)
    const [activeId, setActiveId] = useState<string | null>(null)
    const { refetch } = query

    const open = useCallback((target: TopologyTarget) => {
        setKinds((current) => (current.has(target.kind) ? current : new Set(current).add(target.kind)))
        setRequest(target)
        setActiveId(target.id)
    }, [])

    const settle = useCallback((outcome: TopologyOpenOutcome) => {
        setRequest(null)
        if (outcome.type === 'opened') return
        setActiveId(null)
        const what = `${KIND_META[outcome.target.kind].label} ${outcome.target.name}`
        if (outcome.type === 'missing') {
            toast.warning(`${what} no longer exists`, {
                description: 'It was removed after this map was drawn.',
                action: { label: 'Refresh map', onClick: () => { void refetch() } },
            })
        } else {
            toast.error(`Couldn't open ${what}`, { description: outcome.message || undefined })
        }
    }, [refetch])

    const close = useCallback(() => setActiveId(null), [])

    const data = query.data
    if (data === undefined) {
        return query.isError ? (
            <div className="rounded-lg border bg-surface">
                <ErrorState
                    title="Couldn't load the topology"
                    error={query.error}
                    onRetry={() => { void refetch() }}
                    isRetrying={query.isFetching}
                />
            </div>
        ) : (
            <Skeleton className={FRAME} aria-label="Loading the topology" />
        )
    }

    const notice = unavailableNotice(data)

    if ((data.nodes ?? []).length === 0) {
        return (
            <div className="rounded-lg border bg-surface">
                <EmptyState
                    icon={Workflow}
                    title={`Nothing to map in ${namespace}`}
                    description={notice || 'This namespace has no ingresses, services, deployments or pods.'}
                />
            </div>
        )
    }

    return (
        <div className="space-y-3">
            {query.isError ? (
                <StaleNotice error={query.error} onRetry={() => { void refetch() }} isRetrying={query.isFetching}>
                    Showing the last map Bridge received.
                </StaleNotice>
            ) : null}

            {notice ? <InlineAlert tone="info">{notice}</InlineAlert> : null}

            <TopologyMap
                className={FRAME}
                data={data}
                namespace={namespace}
                activeId={activeId}
                pendingId={request?.id ?? null}
                onOpen={open}
            />

            <TopologySheets namespace={namespace} kinds={kinds} request={request} onSettled={settle} onClosed={close} />
        </div>
    )
}
