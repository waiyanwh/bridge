import { ShieldCheck } from 'lucide-react'
import {
    NETWORK_POLICY_NOUN,
    NetworkPolicyDetailSheet,
    networkPolicyColumns,
    networkPolicyColumnsAllNamespaces,
    networkPolicyKey,
    networkPolicyRowLabel,
    networkPolicySearchText,
} from '@/components/network'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { ALL_NAMESPACES, useActiveNamespace, useNetworkPolicies, useUrlDetailSelection } from '@/hooks'

export function NetworkPoliciesPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const query = useNetworkPolicies(apiNamespace)
    const policies = query.data?.networkPolicies
    const selection = useUrlDetailSelection(policies, networkPolicyKey)

    return (
        <>
            <PageHeader
                title="Network Policies"
                description={`Rules that limit pod traffic ${scope}.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={policies}
                query={query}
                columns={isAll ? networkPolicyColumnsAllNamespaces : networkPolicyColumns}
                keyExtractor={networkPolicyKey}
                itemName={NETWORK_POLICY_NOUN}
                searchValue={networkPolicySearchText}
                searchPlaceholder="Search network policies…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={networkPolicyRowLabel}
                empty={{
                    icon: ShieldCheck,
                    title: isAll ? 'No network policies in this cluster' : `No network policies in ${namespace}`,
                    description: isAll
                        ? 'Without a network policy, pods accept and open connections freely.'
                        : 'Without a network policy, pods in this namespace accept and open connections freely.',
                    action: isAll ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <NetworkPolicyDetailSheet
                policy={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
