import { Database } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import {
    STATEFUL_SET_NOUN,
    StatefulSetDetailSheet,
    statefulSetColumns,
    statefulSetColumnsAllNamespaces,
    statefulSetKey,
    statefulSetRowLabel,
    statefulSetSearchText,
} from '@/components/workloads'
import { ALL_NAMESPACES, useActiveNamespace, useStatefulSets, useUrlDetailSelection } from '@/hooks'

export function StatefulSetsPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const query = useStatefulSets(apiNamespace)
    const statefulSets = query.data?.statefulSets
    const selection = useUrlDetailSelection(statefulSets, statefulSetKey)

    return (
        <>
            <PageHeader
                title="StatefulSets"
                description={`Workloads with stable pod names and storage ${scope}.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={statefulSets}
                query={query}
                columns={isAll ? statefulSetColumnsAllNamespaces : statefulSetColumns}
                keyExtractor={statefulSetKey}
                itemName={STATEFUL_SET_NOUN}
                searchValue={statefulSetSearchText}
                searchPlaceholder="Search stateful sets…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={statefulSetRowLabel}
                empty={{
                    icon: Database,
                    title: isAll ? 'No stateful sets in this cluster' : `No stateful sets in ${namespace}`,
                    description: 'Stateful sets run workloads that need stable pod names and storage, such as databases.',
                    action: isAll ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <StatefulSetDetailSheet
                statefulSet={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
