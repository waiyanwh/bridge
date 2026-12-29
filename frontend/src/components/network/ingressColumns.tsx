import type { IngressInfo } from '@/api'
import { ageColumn, nameColumn, TextOrDash, withNamespaceColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { ListCell } from './ListCell'

/* How an ingress is listed, shared by every table of ingresses. */

export const INGRESS_NOUN = { one: 'ingress', other: 'ingresses' }
export const ingressKey = (ingress: IngressInfo) => `${ingress.namespace}/${ingress.name}`
export const ingressSearchText = (ingress: IngressInfo) =>
    `${ingress.name} ${ingress.namespace} ${ingress.class} ${(ingress.addresses ?? []).join(' ')} ${(ingress.hosts ?? []).join(' ')}`
export const ingressRowLabel = (ingress: IngressInfo) => `Open details for ingress ${ingress.name}`

/** An ingress without host rules answers for every host name that reaches its controller. */
export const ANY_HOST = 'Any host'

const firstHost = (ingress: IngressInfo) => ingress.hosts?.[0] ?? ''

const hostsColumn: Column<IngressInfo> = {
    key: 'hosts',
    header: 'Hosts',
    width: '26%',
    sortable: true,
    sortingFn: (a, b) => firstHost(a).localeCompare(firstHost(b)) || (a.hosts?.length ?? 0) - (b.hosts?.length ?? 0),
    render: (ingress) => (ingress.hosts?.length ? (
        <ListCell items={ingress.hosts} />
    ) : (
        <span className="text-muted-foreground" title="No rule names a host: this ingress answers for any host name">
            {ANY_HOST}
        </span>
    )),
}

const classColumn: Column<IngressInfo> = {
    key: 'class',
    header: 'Class',
    width: '8rem',
    sortable: true,
    hideBelow: 'lg',
    className: 'text-muted-foreground',
    title: (ingress) => ingress.class || undefined,
    render: (ingress) => <TextOrDash value={ingress.class} />,
}

const addressColumn: Column<IngressInfo> = {
    key: 'address',
    header: 'Address',
    width: '22%',
    sortable: true,
    hideBelow: 'sm',
    className: 'text-muted-foreground',
    title: (ingress) => ingress.addresses?.join('\n') || 'No controller has published an address for this ingress',
    render: (ingress) => (ingress.addresses?.length ? (
        <ListCell items={ingress.addresses} className="font-mono text-[0.8125rem]" />
    ) : (
        'No address'
    )),
}

export const ingressColumns: Column<IngressInfo>[] = [
    nameColumn<IngressInfo>(), hostsColumn, classColumn, addressColumn, ageColumn<IngressInfo>(),
]

/** With Namespace added, for lists that span namespaces. The others give way to it sooner, so the name stays readable. */
export const ingressColumnsAllNamespaces = withNamespaceColumn<IngressInfo>([
    nameColumn(), hostsColumn, { ...classColumn, hideBelow: 'xl' }, { ...addressColumn, hideBelow: 'lg' }, ageColumn(),
])
