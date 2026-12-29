import { useState } from 'react'
import { Cable, Network } from 'lucide-react'
import type { ServiceInfo, ServicePortInfo } from '@/api'
import { ResourceEvents } from '@/components/events'
import { Capped, Dash, ResourceSheet, SheetSections, type ResourceSheetTab } from '@/components/resource'
import { ForwardPortDialog } from '@/components/tunnels'
import { Button } from '@/components/ui/button'
import { DetailItem, DetailList, DetailSection, KeyValueList } from '@/components/ui/detail'
import { StatusDot } from '@/components/ui/status-dot'
import { AddressList, type AddressEntry } from './AddressList'
import { HEADLESS_HINT } from './serviceColumns'
import { endpointStatus } from './serviceEndpoints'
import { forwardablePorts } from './servicePorts'

interface ServiceDetailSheetProps {
    service: ServiceInfo | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The service has left the list. */
    isGone?: boolean
}

/** What each service type means for who can reach it. */
const TYPE_HINT: Record<string, string> = {
    ClusterIP: 'Reachable from inside the cluster only.',
    NodePort: 'Reachable from inside the cluster, and on a fixed port of every node.',
    LoadBalancer: 'Published outside the cluster through a load balancer.',
    ExternalName: 'An alias inside the cluster for a DNS name outside it.',
}

export function ServiceDetailSheet({ service, open, onOpenChange, isGone = false }: ServiceDetailSheetProps) {
    const [forwardOpen, setForwardOpen] = useState(false)

    if (!service) return null
    const { name, namespace } = service
    // An ExternalName service points at a DNS name: there is no pod behind it to forward to.
    const canForward = service.type !== 'ExternalName'

    const tabs: ResourceSheetTab[] = [
        {
            value: 'overview',
            label: 'Overview',
            content: <ServiceOverview key={`${namespace}/${name}`} service={service} />,
        },
        {
            value: 'events',
            label: 'Events',
            content: <ResourceEvents namespace={namespace} kind="Service" name={name} />,
        },
    ]

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Service"
            icon={Network}
            name={name}
            namespace={namespace}
            yaml={{ resourceType: 'services' }}
            actions={canForward ? (
                <>
                    <Button variant="outline" size="sm" onClick={() => setForwardOpen(true)} disabled={isGone}>
                        <Cable className="h-3.5 w-3.5" aria-hidden="true" />
                        Forward a port
                    </Button>
                    <ForwardPortDialog
                        open={forwardOpen}
                        onOpenChange={setForwardOpen}
                        namespace={namespace}
                        resourceType="service"
                        resourceName={name}
                        availablePorts={forwardablePorts(service.portDetails)}
                    />
                </>
            ) : undefined}
            isGone={isGone}
            tabs={tabs}
        />
    )
}

/** What session affinity and the traffic policy mean; both are easy to mix up by name alone. */
const SESSION_AFFINITY_HINT: Record<string, string> = {
    None: 'Each connection can reach a different endpoint.',
    ClientIP: 'Connections from one client IP go to the same endpoint.',
}
const TRAFFIC_POLICY_HINT: Record<string, string> = {
    Cluster: 'Outside traffic can be passed on to another node, which hides the client IP.',
    Local: 'Outside traffic stays on the node it arrives at and keeps the client IP. Nodes without an endpoint drop it.',
}

function ServiceOverview({ service }: { service: ServiceInfo }) {
    const { headless, externalAddresses = [], externalIPs = [], ipFamilies = [] } = service
    const isAlias = service.type === 'ExternalName'

    const addresses: AddressEntry[] = [{ value: `${service.name}.${service.namespace}.svc`, caption: 'DNS name inside the cluster' }]
    if (isAlias && service.externalName) {
        addresses.push({ value: service.externalName, caption: 'External name. The DNS name inside the cluster answers with it.' })
    }
    if (service.clusterIP && !headless) addresses.push({ value: service.clusterIP, caption: 'Cluster IP' })
    addresses.push(
        ...externalAddresses.map((value) => ({ value, caption: 'Load balancer' })),
        ...externalIPs.map((value) => ({ value, caption: 'External IP set on the service. Traffic for it has to be routed to the nodes.' })),
    )

    return (
        <SheetSections>
            <DetailSection title="Details">
                <DetailList>
                    <DetailItem label="Type">
                        {service.type ? <Explained value={service.type} hint={TYPE_HINT[service.type]} /> : null}
                    </DetailItem>
                    {ipFamilies.length > 0 ? <DetailItem label="IP families">{ipFamilies.join(', ')}</DetailItem> : null}
                    {service.sessionAffinity && !isAlias ? (
                        <DetailItem label="Session affinity">
                            <Explained value={service.sessionAffinity} hint={SESSION_AFFINITY_HINT[service.sessionAffinity]} />
                        </DetailItem>
                    ) : null}
                    {service.externalTrafficPolicy ? (
                        <DetailItem label="External traffic">
                            <Explained value={service.externalTrafficPolicy} hint={TRAFFIC_POLICY_HINT[service.externalTrafficPolicy]} />
                        </DetailItem>
                    ) : null}
                    <DetailItem label="Age">{service.age}</DetailItem>
                </DetailList>
            </DetailSection>

            <DetailSection title="Addresses">
                <AddressList entries={addresses} />
                {headless ? <p className="text-sm text-muted-foreground">Headless. {HEADLESS_HINT}</p> : null}
                {service.type === 'LoadBalancer' && externalAddresses.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                        No external address yet. The load balancer may still be starting, or the cluster has no controller
                        that provides one. Problems are listed under Events.
                    </p>
                ) : null}
            </DetailSection>

            {isAlias ? null : (
                <>
                    <DetailSection title="Endpoints">
                        <Endpoints service={service} />
                    </DetailSection>
                    <DetailSection title="Pod selector">
                        <KeyValueList
                            entries={service.selector}
                            emptyLabel="None. This service does not pick pods by label: its endpoints are managed by hand or by a controller."
                        />
                    </DetailSection>
                </>
            )}

            <DetailSection title={service.portDetails.length > 0 ? `Ports (${service.portDetails.length})` : 'Ports'}>
                <PortsTable ports={service.portDetails} />
            </DetailSection>
        </SheetSections>
    )
}

function Explained({ value, hint }: { value: string; hint: string | undefined }) {
    return (
        <>
            {value}
            {hint ? <span className="block text-xs text-muted-foreground">{hint}</span> : null}
        </>
    )
}

function Endpoints({ service }: { service: ServiceInfo }) {
    const status = endpointStatus(service)
    if (!status) {
        return (
            <p className="text-sm text-muted-foreground">
                Not available. Bridge could not list the endpoint slices, which your access to this cluster may not include.
            </p>
        )
    }
    return (
        <>
            <StatusDot tone={status.tone} label={status.label} />
            {status.hint ? <p className="text-sm text-muted-foreground">{status.hint}</p> : null}
        </>
    )
}

const PORT_NOUN = { one: 'port', other: 'ports' }
/** Ports rendered at first. */
const INITIAL_PORTS = 20
const CELL = 'px-3 py-2 align-top'

function PortsTable({ ports }: { ports: ServicePortInfo[] }) {
    if (ports.length === 0) {
        return <p className="text-sm text-muted-foreground">This service declares no ports.</p>
    }
    const hasNodePorts = ports.some((port) => port.nodePort !== undefined)

    return (
        <Capped items={ports} limit={INITIAL_PORTS} noun={PORT_NOUN}>
            {(visible) => (
                <div className="overflow-hidden rounded-md border bg-surface">
                    <table className="w-full table-fixed border-collapse text-sm">
                        <thead>
                            <tr className="border-b bg-muted/50 text-left text-xs text-muted-foreground">
                                <th scope="col" className={`${CELL} font-medium`}>Port</th>
                                <th scope="col" className={`${CELL} font-medium`}>Target port</th>
                                <th scope="col" className={`${CELL} font-medium`}>Protocol</th>
                                {hasNodePorts ? <th scope="col" className={`${CELL} font-medium`}>Node port</th> : null}
                            </tr>
                        </thead>
                        <tbody className="divide-y">
                            {visible.map((port, index) => (
                                <tr key={`${port.port}-${port.protocol}-${index}`}>
                                    <td className={CELL}>
                                        <span className="font-mono text-[0.8125rem]">{port.port}</span>
                                        {port.name ? <PortNote>{port.name}</PortNote> : null}
                                    </td>
                                    <td className={`${CELL} font-mono text-[0.8125rem] [overflow-wrap:anywhere]`}>{port.targetPort}</td>
                                    <td className={`${CELL} text-muted-foreground`}>
                                        {port.protocol}
                                        {port.appProtocol ? <PortNote>{port.appProtocol}</PortNote> : null}
                                    </td>
                                    {hasNodePorts ? (
                                        <td className={`${CELL} font-mono text-[0.8125rem]`}>{port.nodePort ?? <Dash />}</td>
                                    ) : null}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </Capped>
    )
}

function PortNote({ children }: { children: string }) {
    return <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{children}</span>
}
