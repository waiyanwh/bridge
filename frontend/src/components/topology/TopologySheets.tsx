import { useEffect, useRef } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import type { DeploymentsResponse, IngressesResponse, ServicesResponse } from '@/api'
import { IngressDetailSheet, ServiceDetailSheet } from '@/components/network'
import { PodDetailSheet } from '@/components/pods'
import { DeploymentDetailSheet } from '@/components/workloads'
import { useDeployments, useDetailSelection, useIngresses, usePods, useServices, type DetailSelection } from '@/hooks'
import type { PodsResponse } from '@/types'
import type { ResourceKind } from './model'
import type { TopologyTarget } from './TopologyNodes'

/** What became of a click on the map once the resource's list had answered. */
export type TopologyOpenOutcome =
    | { type: 'opened' }
    /** The resource is not in the cluster any more: the map is older than the list. */
    | { type: 'missing'; target: TopologyTarget }
    | { type: 'failed'; target: TopologyTarget; message: string }

interface TopologySheetsProps {
    namespace: string
    /** Kinds that have been clicked at least once. Only their lists are requested. */
    kinds: ReadonlySet<ResourceKind>
    /** The click that is waiting for its list. */
    request: TopologyTarget | null
    onSettled: (outcome: TopologyOpenOutcome) => void
    onClosed: () => void
}

/**
 * The detail sheets behind the map. The map knows names; the sheets want the live objects the
 * list pages show. So a click is looked up in that kind's list (same namespace, same name) and the
 * sheet then follows the list, exactly as on the kind's own page.
 */
export function TopologySheets({ namespace, kinds, request, onSettled, onClosed }: TopologySheetsProps) {
    const props = (kind: ResourceKind): KindProps => ({
        namespace,
        request: request?.kind === kind ? request : null,
        onSettled,
        onClosed,
    })
    return (
        <>
            {kinds.has('ingress') ? <IngressTarget {...props('ingress')} /> : null}
            {kinds.has('service') ? <ServiceTarget {...props('service')} /> : null}
            {kinds.has('deployment') ? <DeploymentTarget {...props('deployment')} /> : null}
            {kinds.has('pod') ? <PodTarget {...props('pod')} /> : null}
        </>
    )
}

interface KindProps {
    namespace: string
    request: TopologyTarget | null
    onSettled: (outcome: TopologyOpenOutcome) => void
    onClosed: () => void
}

const keyOf = (item: { namespace: string; name: string }) => `${item.namespace}/${item.name}`

function useTargetSelection<TData, T extends { namespace: string; name: string }>(
    query: UseQueryResult<TData, Error>,
    // A module-level function, one per kind.
    itemsOf: (data: TData) => T[],
    { namespace, request, onSettled }: KindProps,
): DetailSelection<T> {
    const items = query.data === undefined ? undefined : itemsOf(query.data)
    const selection = useDetailSelection(items, keyOf)
    const { select } = selection
    const { refetch } = query

    // Read when a click arrives. As dependencies they would restart the lookup on every poll.
    const latestItems = useRef(items)
    useEffect(() => {
        latestItems.current = items
    })

    useEffect(() => {
        if (!request) return
        let current = true
        const find = (list: T[] | undefined) =>
            list?.find((candidate) => candidate.name === request.name && candidate.namespace === namespace)
        const open = (item: T) => {
            select(item)
            onSettled({ type: 'opened' })
        }

        const held = find(latestItems.current)
        if (held) {
            open(held)
            return
        }

        // Not in the list we hold, which may be older than the map: with auto-refresh off it can be
        // much older. Ask again before saying it is gone. A request already under way is joined.
        void refetch({ cancelRefetch: false }).then((result) => {
            if (!current) return
            const item = result.data === undefined ? undefined : find(itemsOf(result.data))
            if (item) open(item)
            else if (result.isError || result.data === undefined) onSettled({ type: 'failed', target: request, message: result.error?.message ?? '' })
            else onSettled({ type: 'missing', target: request })
        })
        return () => {
            current = false
        }
    }, [request, namespace, refetch, itemsOf, select, onSettled])

    return selection
}

function sheetProps<T>(selection: DetailSelection<T>, onClosed: () => void) {
    return {
        open: selection.open,
        isGone: selection.isGone,
        onOpenChange: (open: boolean) => {
            selection.setOpen(open)
            if (!open) onClosed()
        },
    }
}

const ingressesOf = (data: IngressesResponse) => data.ingresses
const servicesOf = (data: ServicesResponse) => data.services
const deploymentsOf = (data: DeploymentsResponse) => data.deployments
const podsOf = (data: PodsResponse) => data.pods

function IngressTarget(props: KindProps) {
    const query = useIngresses(props.namespace)
    const selection = useTargetSelection(query, ingressesOf, props)
    return <IngressDetailSheet ingress={selection.item} {...sheetProps(selection, props.onClosed)} />
}

function ServiceTarget(props: KindProps) {
    const query = useServices(props.namespace)
    const selection = useTargetSelection(query, servicesOf, props)
    return <ServiceDetailSheet service={selection.item} {...sheetProps(selection, props.onClosed)} />
}

function DeploymentTarget(props: KindProps) {
    const query = useDeployments(props.namespace)
    const selection = useTargetSelection(query, deploymentsOf, props)
    return <DeploymentDetailSheet deployment={selection.item} {...sheetProps(selection, props.onClosed)} />
}

function PodTarget(props: KindProps) {
    const query = usePods(props.namespace)
    const selection = useTargetSelection(query, podsOf, props)
    return <PodDetailSheet pod={selection.item} {...sheetProps(selection, props.onClosed)} />
}
