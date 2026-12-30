import type { ServiceInfo } from '@/api'
import { ageColumn, Dash, nameColumn, TextOrDash, withNamespaceColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { ListCell } from './ListCell'

/*
 * How a service is listed, shared by every table of services. These are module constants on
 * purpose: the table memoises its rows on the column array.
 */

export const SERVICE_NOUN = { one: 'service', other: 'services' }
export const serviceKey = (service: ServiceInfo) => `${service.namespace}/${service.name}`
export const serviceSearchText = (service: ServiceInfo) =>
    [
        service.name, service.namespace, service.type, service.clusterIP, service.headless ? 'headless' : '',
        ...(service.ports ?? []), ...(service.externalAddresses ?? []), ...(service.externalIPs ?? []), service.externalName ?? '',
    ].join(' ')
export const serviceRowLabel = (service: ServiceInfo) => `Open details for service ${service.name}`

export const HEADLESS_HINT = 'No cluster IP. DNS answers with the addresses of the pods themselves.'

const typeColumn: Column<ServiceInfo> = {
    key: 'type',
    header: 'Type',
    width: '8rem',
    sortable: true,
    title: (service) => service.type || undefined,
    render: (service) => <TextOrDash value={service.type} />,
}

const clusterIPColumn: Column<ServiceInfo> = {
    key: 'clusterIP',
    header: 'Cluster IP',
    width: '8.5rem',
    sortable: true,
    hideBelow: 'md',
    className: 'text-muted-foreground',
    title: (service) => (service.headless ? `Headless. ${HEADLESS_HINT}` : service.clusterIP || undefined),
    render: (service) => {
        if (service.headless) return 'Headless'
        if (!service.clusterIP) return <Dash />
        return <span className="font-mono text-[0.8125rem]">{service.clusterIP}</span>
    },
}

const portsColumn: Column<ServiceInfo> = {
    key: 'ports',
    header: 'Ports',
    width: '24%',
    hideBelow: 'sm',
    render: (service) => (
        <ListCell items={service.ports} visible={2} className="font-mono text-[0.8125rem] text-muted-foreground" />
    ),
}

export const serviceColumns: Column<ServiceInfo>[] = [
    nameColumn<ServiceInfo>(), typeColumn, clusterIPColumn, portsColumn, ageColumn<ServiceInfo>(),
]

/** With Namespace added, for lists that span namespaces. The others give way to it sooner, so the name stays readable. */
export const serviceColumnsAllNamespaces = withNamespaceColumn<ServiceInfo>([
    nameColumn(), typeColumn, { ...clusterIPColumn, hideBelow: 'lg' }, { ...portsColumn, hideBelow: 'md' }, ageColumn(),
])
