import { Globe } from 'lucide-react'
import {
    INGRESS_NOUN,
    IngressDetailSheet,
    ingressColumns,
    ingressColumnsAllNamespaces,
    ingressKey,
    ingressRowLabel,
    ingressSearchText,
} from '@/components/network'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { ALL_NAMESPACES, useActiveNamespace, useIngresses, useUrlDetailSelection } from '@/hooks'

export function IngressesPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const query = useIngresses(apiNamespace)
    const ingresses = query.data?.ingresses
    const selection = useUrlDetailSelection(ingresses, ingressKey)

    return (
        <>
            <PageHeader
                title="Ingresses"
                description={`Routes from outside the cluster to services ${scope}.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={ingresses}
                query={query}
                columns={isAll ? ingressColumnsAllNamespaces : ingressColumns}
                keyExtractor={ingressKey}
                itemName={INGRESS_NOUN}
                searchValue={ingressSearchText}
                searchPlaceholder="Search ingresses…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={ingressRowLabel}
                empty={{
                    icon: Globe,
                    title: isAll ? 'No ingresses in this cluster' : `No ingresses in ${namespace}`,
                    description: isAll
                        ? 'An ingress routes HTTP traffic from outside the cluster to a service. None exist yet.'
                        : 'An ingress routes HTTP traffic from outside the cluster to a service. None exist in this namespace.',
                    action: isAll ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <IngressDetailSheet
                ingress={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
