import { TrendingUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import {
    HPA_NOUN,
    HPADetailSheet,
    hpaColumns,
    hpaColumnsAllNamespaces,
    hpaKey,
    hpaRowLabel,
    hpaSearchText,
} from '@/components/workloads'
import { ALL_NAMESPACES, useActiveNamespace, useHPAs, useUrlDetailSelection } from '@/hooks'

export function HPAPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const query = useHPAs(apiNamespace)
    const hpas = query.data?.hpas
    const selection = useUrlDetailSelection(hpas, hpaKey)

    return (
        <>
            <PageHeader
                title="Autoscalers"
                description={`Horizontal pod autoscalers and the workloads they scale ${scope}.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={hpas}
                query={query}
                columns={isAll ? hpaColumnsAllNamespaces : hpaColumns}
                keyExtractor={hpaKey}
                itemName={HPA_NOUN}
                searchValue={hpaSearchText}
                searchPlaceholder="Search autoscalers…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={hpaRowLabel}
                empty={{
                    icon: TrendingUp,
                    title: isAll ? 'No autoscalers in this cluster' : `No autoscalers in ${namespace}`,
                    description: 'A horizontal pod autoscaler adds and removes replicas of a workload to follow its load.',
                    action: isAll ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <HPADetailSheet
                hpa={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
