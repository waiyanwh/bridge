import { FileCog } from 'lucide-react'
import {
    CONFIG_MAP_NOUN,
    ChooseNamespace,
    ConfigMapDetailSheet,
    configMapColumns,
    configMapColumnsAllNamespaces,
    configMapKey,
    configMapRowLabel,
    configMapSearchText,
} from '@/components/config'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { ALL_NAMESPACES, CONFIG_LISTS_SPAN_NAMESPACES, useActiveNamespace, useConfigMaps, useUrlDetailSelection } from '@/hooks'

const DESCRIPTION = 'Configuration that workloads read as files or environment variables'

export function ConfigMapsPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const canList = !isAll || CONFIG_LISTS_SPAN_NAMESPACES
    const query = useConfigMaps(apiNamespace, { enabled: canList })
    const configMaps = query.data?.configMaps
    const selection = useUrlDetailSelection(configMaps, configMapKey)

    if (!canList) {
        return (
            <>
                <PageHeader title="ConfigMaps" description={`${DESCRIPTION}.`} />
                <ChooseNamespace icon={FileCog} what="config maps" />
            </>
        )
    }

    return (
        <>
            <PageHeader
                title="ConfigMaps"
                description={`${DESCRIPTION} ${scope}.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={configMaps}
                query={query}
                columns={isAll ? configMapColumnsAllNamespaces : configMapColumns}
                keyExtractor={configMapKey}
                itemName={CONFIG_MAP_NOUN}
                searchValue={configMapSearchText}
                searchPlaceholder="Search config maps…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={configMapRowLabel}
                empty={{
                    icon: FileCog,
                    title: isAll ? 'No config maps in this cluster' : `No config maps in ${namespace}`,
                    description: 'Config maps hold settings and files that pods read at start-up.',
                    action: !isAll && CONFIG_LISTS_SPAN_NAMESPACES ? (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ) : undefined,
                }}
            />

            <ConfigMapDetailSheet
                configMap={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
