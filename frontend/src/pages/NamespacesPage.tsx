import { useMemo } from 'react'
import { FolderTree } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import {
    NAMESPACE_NOUN,
    namespaceColumns,
    namespaceKey,
    namespacePath,
    namespaceRowLabel,
    namespaceSearchText,
    toNamespaceRows,
    type NamespaceRow,
} from '@/components/namespaces'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { useNamespaces, usePods } from '@/hooks'
import { formatCount } from '@/lib/format'

const POD_NOUN = { one: 'pod', other: 'pods' }

/** The stacked layout on narrow screens. */
function NamespaceCard({ row }: { row: NamespaceRow }) {
    return (
        <span className="flex items-center justify-between gap-3">
            <span className="min-w-0 font-mono text-[0.8125rem] font-medium [overflow-wrap:anywhere]">{row.name}</span>
            {row.pods !== null ? (
                <span className="shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                    {formatCount(row.pods, POD_NOUN)}
                    {row.failing ? <span className="block font-medium text-status-warning">{row.failing} failing</span> : null}
                </span>
            ) : null}
        </span>
    )
}

export function NamespacesPage() {
    const navigate = useNavigate()
    const query = useNamespaces()
    // The namespaces endpoint returns names only. The pod list of the whole cluster supplies the counts.
    const pods = usePods('')
    const names = query.data?.namespaces
    const rows = useMemo(
        () => (names ? toNamespaceRows(names, pods.data?.pods, pods.isError) : undefined),
        [names, pods.data, pods.isError],
    )

    return (
        <>
            <PageHeader
                title="Namespaces"
                description="The namespaces of this cluster. Open one to see its quotas, workloads and recent events."
                actions={<RefreshButton onRefresh={() => Promise.all([query.refetch(), pods.refetch()])} />}
            />

            <DataTable
                data={rows}
                query={query}
                columns={namespaceColumns}
                keyExtractor={namespaceKey}
                itemName={NAMESPACE_NOUN}
                searchValue={namespaceSearchText}
                searchPlaceholder="Search namespaces…"
                onRowClick={(row) => navigate(namespacePath(row.name))}
                rowLabel={namespaceRowLabel}
                mobileRender={(row) => <NamespaceCard row={row} />}
                empty={{
                    icon: FolderTree,
                    title: 'No namespaces',
                    description: 'The cluster answered with an empty list. Every cluster normally has at least one, so refresh to check again.',
                }}
            />
        </>
    )
}
