import { Grid3X3 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import {
    DAEMON_SET_NOUN,
    DaemonSetDetailSheet,
    daemonSetColumns,
    daemonSetColumnsAllNamespaces,
    daemonSetKey,
    daemonSetRowLabel,
    daemonSetSearchText,
} from '@/components/workloads'
import { ALL_NAMESPACES, useActiveNamespace, useDaemonSets, useUrlDetailSelection } from '@/hooks'

export function DaemonSetsPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const query = useDaemonSets(apiNamespace)
    const daemonSets = query.data?.daemonSets
    const selection = useUrlDetailSelection(daemonSets, daemonSetKey)

    return (
        <>
            <PageHeader
                title="DaemonSets"
                description={`Workloads that run one pod per node ${scope}.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={daemonSets}
                query={query}
                columns={isAll ? daemonSetColumnsAllNamespaces : daemonSetColumns}
                keyExtractor={daemonSetKey}
                itemName={DAEMON_SET_NOUN}
                searchValue={daemonSetSearchText}
                searchPlaceholder="Search daemon sets…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={daemonSetRowLabel}
                empty={{
                    icon: Grid3X3,
                    title: isAll ? 'No daemon sets in this cluster' : `No daemon sets in ${namespace}`,
                    description: 'Daemon sets run one pod on every node, for agents such as log collectors and network plugins.',
                    action: isAll ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <DaemonSetDetailSheet
                daemonSet={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
