import { Server } from 'lucide-react'
import { NODE_NOUN, NodeDetailSheet, nodeColumns, nodeKey, nodeRowLabel, nodeSearchText } from '@/components/nodes'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { useNodes, useUrlDetailSelection } from '@/hooks'

export function NodesPage() {
    const query = useNodes()
    const nodes = query.data?.nodes
    const selection = useUrlDetailSelection(nodes, nodeKey)

    return (
        <>
            <PageHeader
                title="Nodes"
                description="The machines that run this cluster's pods, with their health and capacity."
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={nodes}
                query={query}
                columns={nodeColumns}
                keyExtractor={nodeKey}
                itemName={NODE_NOUN}
                searchValue={nodeSearchText}
                searchPlaceholder="Search nodes…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={nodeRowLabel}
                empty={{
                    icon: Server,
                    title: 'No nodes in this cluster',
                    description: 'The cluster reported no nodes. Pods cannot run until one joins.',
                }}
            />

            <NodeDetailSheet
                node={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
