import { useState } from 'react'
import { Box, Layers, Network } from 'lucide-react'
import { EventsList } from '@/components/events'
import {
    SERVICE_NOUN,
    ServiceDetailSheet,
    serviceColumns,
    serviceKey,
    serviceRowLabel,
    serviceSearchText,
} from '@/components/network'
import { POD_NOUN, PodDetailSheet, podColumns, podKey, podRowLabel, podSearchText } from '@/components/pods'
import { QueryBoundary } from '@/components/resource'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
    DEPLOYMENT_NOUN,
    DeploymentDetailSheet,
    deploymentColumns,
    deploymentKey,
    deploymentRowLabel,
    deploymentSearchText,
} from '@/components/workloads'
import { useDeployments, useDetailSelection, useEvents, usePods, useServices } from '@/hooks'
import { formatNumber } from '@/lib/format'

/*
 * What lives in one namespace. Each panel owns its query and its detail sheet and is mounted only
 * while its tab is selected, so a namespace with thousands of pods costs nothing on the other tabs.
 * `namespace` always comes from the page's URL, never from the namespace picker.
 */

function NamespacePods({ namespace }: { namespace: string }) {
    const query = usePods(namespace)
    const pods = query.data?.pods
    const selection = useDetailSelection(pods, podKey)
    return (
        <>
            <DataTable
                data={pods}
                query={query}
                columns={podColumns}
                keyExtractor={podKey}
                itemName={POD_NOUN}
                searchValue={podSearchText}
                searchPlaceholder="Search pods…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={podRowLabel}
                empty={{ icon: Box, title: `No pods in ${namespace}`, description: 'Nothing is running in this namespace.' }}
            />
            <PodDetailSheet pod={selection.item} open={selection.open} onOpenChange={selection.setOpen} isGone={selection.isGone} />
        </>
    )
}

function NamespaceDeployments({ namespace }: { namespace: string }) {
    const query = useDeployments(namespace)
    const deployments = query.data?.deployments
    const selection = useDetailSelection(deployments, deploymentKey)
    return (
        <>
            <DataTable
                data={deployments}
                query={query}
                columns={deploymentColumns}
                keyExtractor={deploymentKey}
                itemName={DEPLOYMENT_NOUN}
                searchValue={deploymentSearchText}
                searchPlaceholder="Search deployments…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={deploymentRowLabel}
                empty={{
                    icon: Layers,
                    title: `No deployments in ${namespace}`,
                    description: 'Deployments keep a set number of identical pods running and roll out new versions of them.',
                }}
            />
            <DeploymentDetailSheet
                deployment={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}

function NamespaceServices({ namespace }: { namespace: string }) {
    const query = useServices(namespace)
    const services = query.data?.services
    const selection = useDetailSelection(services, serviceKey)
    return (
        <>
            <DataTable
                data={services}
                query={query}
                columns={serviceColumns}
                keyExtractor={serviceKey}
                itemName={SERVICE_NOUN}
                searchValue={serviceSearchText}
                searchPlaceholder="Search services…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={serviceRowLabel}
                empty={{
                    icon: Network,
                    title: `No services in ${namespace}`,
                    description: 'Services give a group of pods one stable address.',
                }}
            />
            <ServiceDetailSheet
                service={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}

/** Events rendered at first, and added each time the reader asks for more. A busy namespace records thousands an hour. */
const EVENTS_STEP = 50

function NamespaceEvents({ namespace }: { namespace: string }) {
    const query = useEvents(namespace)
    const [limit, setLimit] = useState(EVENTS_STEP)
    return (
        <QueryBoundary query={query} what="events">
            {(data) => {
                // Newest first, as the API sends them.
                const events = data.events ?? []
                const hidden = Math.max(0, events.length - limit)
                return (
                    <div className="space-y-3">
                        <p className="flex min-h-9 items-center text-sm tabular-nums text-muted-foreground">
                            {events.length > limit
                                ? `The ${formatNumber(limit)} most recent of ${formatNumber(events.length)} events`
                                : events.length > 0
                                    ? 'Most recent first'
                                    : ''}
                        </p>
                        <EventsList
                            events={events.slice(0, limit)}
                            emptyDescription={`Kubernetes keeps events for about an hour. Nothing has been recorded in ${namespace} since then.`}
                        />
                        {hidden > 0 ? (
                            <div className="flex justify-center pt-1">
                                <Button variant="outline" size="sm" onClick={() => setLimit((current) => current + EVENTS_STEP)}>
                                    Show {formatNumber(Math.min(EVENTS_STEP, hidden))} more
                                    <span className="text-muted-foreground">({formatNumber(hidden)} not shown)</span>
                                </Button>
                            </div>
                        ) : null}
                    </div>
                )
            }}
        </QueryBoundary>
    )
}

const TABS = [
    { value: 'pods', label: 'Pods', Panel: NamespacePods },
    { value: 'deployments', label: 'Deployments', Panel: NamespaceDeployments },
    { value: 'services', label: 'Services', Panel: NamespaceServices },
    { value: 'events', label: 'Events', Panel: NamespaceEvents },
]

/** Pods, deployments, services and recent events of one namespace, one tab at a time. */
export function NamespaceResources({ namespace }: { namespace: string }) {
    const [tab, setTab] = useState(TABS[0].value)
    return (
        <Tabs value={tab} onValueChange={setTab}>
            <TabsList aria-label={`Resources in ${namespace}`}>
                {TABS.map(({ value, label }) => <TabsTrigger key={value} value={value}>{label}</TabsTrigger>)}
            </TabsList>
            {TABS.map(({ value, Panel }) => (
                <TabsContent key={value} value={value} className="pt-4">
                    <Panel namespace={namespace} />
                </TabsContent>
            ))}
        </Tabs>
    )
}
