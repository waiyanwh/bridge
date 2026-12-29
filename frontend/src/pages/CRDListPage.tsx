import { useMemo } from 'react'
import { Puzzle } from 'lucide-react'
import { useParams } from 'react-router-dom'
import {
    CRDDetailSheet,
    CUSTOM_RESOURCE_NOUN,
    buildCustomResourceTable,
    customResourceKey,
    customResourceRowLabel,
    customResourceSearchText,
    groupPath,
    hasNamespaceColumn,
} from '@/components/crd'
import { Breadcrumbs } from '@/components/namespaces'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { ALL_NAMESPACES, useActiveNamespace, useCRDGroups, useCustomResources, useUrlDetailSelection } from '@/hooks'

/** Objects of one custom kind. The namespace picker applies when the kind is namespaced. */
export function CRDListPage() {
    const { group = '', version = '', resource = '' } = useParams<{ group: string; version: string; resource: string }>()
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()

    // What the cluster says about the kind: its name and whether its objects live in namespaces.
    const groups = useCRDGroups()
    const definition = groups.data
        ?.find((entry) => entry.group === group)
        ?.resources?.find((entry) => entry.name === resource)

    // A cluster-scoped kind is listed without a namespace, so changing the picker does not refetch it.
    // Until the kind is known the list waits, rather than asking twice.
    const scopeIsSettled = definition !== undefined || !groups.isPending
    const query = useCustomResources(
        group,
        version,
        resource,
        definition?.namespaced === false ? undefined : apiNamespace || undefined,
        { enabled: scopeIsSettled },
    )
    const printerColumns = query.data?.columns
    const items = query.data?.items

    // If the kind is missing from the definitions (they are cached for a while), the answer itself tells.
    const namespaced = definition?.namespaced ?? (printerColumns ? hasNamespaceColumn(printerColumns) : undefined)
    const spansNamespaces = namespaced === true && isAll

    const table = useMemo(() => buildCustomResourceTable(printerColumns, spansNamespaces), [printerColumns, spansNamespaces])
    // Ages are worked out here, not by the API; recompute them as refreshes come in, at most once a minute.
    const minute = Math.floor(query.dataUpdatedAt / 60_000)
    const rows = useMemo(() => (items ? table.toRows(items, Date.now()) : undefined), [items, table, minute])
    const selection = useUrlDetailSelection(rows, customResourceKey)

    const kind = definition?.kind || resource
    const identifier = <span className="font-mono text-[0.8125rem]">{resource}.{group}/{version}</span>
    const everywhere = namespaced !== true || isAll

    return (
        <>
            <Breadcrumbs items={[{ label: 'Custom Resources', to: '/crds' }, { label: group, to: groupPath(group), mono: true }]} />
            <PageHeader
                title={kind}
                description={
                    namespaced === false
                        ? <>Objects of {identifier}. This kind is cluster-scoped, so the namespace picker does not apply.</>
                        : namespaced === true
                            ? <>Objects of {identifier} {scope}.</>
                            : <>Objects of {identifier}.</>
                }
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                // Another kind has other columns: its sorting and search start afresh.
                key={`${group}/${version}/${resource}`}
                data={rows}
                query={query}
                columns={table.columns}
                keyExtractor={customResourceKey}
                itemName={CUSTOM_RESOURCE_NOUN}
                searchValue={customResourceSearchText}
                searchPlaceholder="Search objects…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={customResourceRowLabel}
                empty={{
                    icon: Puzzle,
                    title: everywhere ? `No ${kind} objects in this cluster` : `No ${kind} objects in ${namespace}`,
                    description: 'Nothing of this kind has been created here.',
                    action: everywhere ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <CRDDetailSheet
                resource={selection.item?.object ?? null}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
                group={group}
                version={version}
                resourceType={resource}
                columns={printerColumns}
            />
        </>
    )
}
