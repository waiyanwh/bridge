import type { NetworkPolicyInfo } from '@/api'
import { ageColumn, Dash, nameColumn, selectorTerms, withNamespaceColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'

/* How a network policy is listed, shared by every table of network policies. */

export const NETWORK_POLICY_NOUN = { one: 'network policy', other: 'network policies' }
export const networkPolicyKey = (policy: NetworkPolicyInfo) => `${policy.namespace}/${policy.name}`
export const networkPolicyRowLabel = (policy: NetworkPolicyInfo) => `Open details for network policy ${policy.name}`

/** `app=web, tier In [api]`, or `''` when the policy selects every pod. */
export function podSelectorText(policy: NetworkPolicyInfo): string {
    return selectorTerms(policy.podSelectorDetail).join(', ')
}

const TYPE_ORDER = ['Ingress', 'Egress']

/** Policy types in a fixed order (`Ingress` before `Egress`), so the column reads the same on every row. */
export function policyTypes(policy: NetworkPolicyInfo): string[] {
    const rank = (type: string) => {
        const index = TYPE_ORDER.indexOf(type)
        return index === -1 ? TYPE_ORDER.length : index
    }
    return [...(policy.policyTypes ?? [])].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

export const networkPolicySearchText = (policy: NetworkPolicyInfo) =>
    `${policy.name} ${policy.namespace} ${podSelectorText(policy) || 'all pods'} ${policyTypes(policy).join(' ')}`

const podSelectorColumn: Column<NetworkPolicyInfo> = {
    key: 'podSelector',
    header: 'Applies to',
    width: '32%',
    sortable: true,
    // Policies for every pod first, then by selector.
    sortingFn: (a, b) => podSelectorText(a).localeCompare(podSelectorText(b)),
    title: (policy) => podSelectorText(policy) || 'Every pod in the namespace',
    render: (policy) => {
        const selector = podSelectorText(policy)
        return selector
            ? <span className="font-mono text-[0.8125rem] text-muted-foreground">{selector}</span>
            : 'All pods'
    },
}

const policyTypesColumn: Column<NetworkPolicyInfo> = {
    key: 'policyTypes',
    header: 'Policy types',
    width: '9rem',
    sortable: true,
    hideBelow: 'md',
    sortingFn: (a, b) => policyTypes(a).join().localeCompare(policyTypes(b).join()),
    className: 'text-muted-foreground',
    title: (policy) => policyTypes(policy).join(', ') || undefined,
    render: (policy) => {
        const types = policyTypes(policy)
        return types.length > 0 ? types.join(', ') : <Dash />
    },
}

export const networkPolicyColumns: Column<NetworkPolicyInfo>[] = [
    nameColumn<NetworkPolicyInfo>(), podSelectorColumn, policyTypesColumn, ageColumn<NetworkPolicyInfo>(),
]

/** With Namespace added, for lists that span namespaces. The others give way to it sooner, so the name stays readable. */
export const networkPolicyColumnsAllNamespaces = withNamespaceColumn<NetworkPolicyInfo>([
    nameColumn(), podSelectorColumn, { ...policyTypesColumn, hideBelow: 'lg' }, ageColumn(),
])
