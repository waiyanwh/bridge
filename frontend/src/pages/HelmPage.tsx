import { Package } from 'lucide-react'
import {
    HELM_RELEASE_NOUN,
    HelmReleaseSheet,
    helmReleaseColumns,
    helmReleaseColumnsAllNamespaces,
    helmReleaseKey,
    helmReleaseRowLabel,
    helmReleaseSearchText,
} from '@/components/helm'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { ALL_NAMESPACES, useActiveNamespace, useHelmReleases, useUrlDetailSelection } from '@/hooks'

export function HelmPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const query = useHelmReleases(apiNamespace)
    const releases = query.data?.releases
    const selection = useUrlDetailSelection(releases, helmReleaseKey)

    return (
        <>
            <PageHeader
                title="Helm Releases"
                description={`Charts installed with Helm ${scope}.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={releases}
                query={query}
                columns={isAll ? helmReleaseColumnsAllNamespaces : helmReleaseColumns}
                keyExtractor={helmReleaseKey}
                itemName={HELM_RELEASE_NOUN}
                searchValue={helmReleaseSearchText}
                searchPlaceholder="Search releases…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={helmReleaseRowLabel}
                empty={{
                    icon: Package,
                    title: isAll ? 'No Helm releases in this cluster' : `No Helm releases in ${namespace}`,
                    description: isAll
                        ? 'Nothing in any namespace of this cluster was installed with Helm.'
                        : 'Nothing in this namespace was installed with Helm.',
                    action: isAll ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <HelmReleaseSheet
                release={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
