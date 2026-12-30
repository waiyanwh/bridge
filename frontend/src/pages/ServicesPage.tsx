import { Network } from 'lucide-react'
import {
    SERVICE_NOUN,
    ServiceDetailSheet,
    serviceColumns,
    serviceColumnsAllNamespaces,
    serviceKey,
    serviceRowLabel,
    serviceSearchText,
} from '@/components/network'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { ALL_NAMESPACES, useActiveNamespace, useServices, useUrlDetailSelection } from '@/hooks'

export function ServicesPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const query = useServices(apiNamespace)
    const services = query.data?.services
    const selection = useUrlDetailSelection(services, serviceKey)

    return (
        <>
            <PageHeader
                title="Services"
                description={`Stable addresses for groups of pods ${scope}.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={services}
                query={query}
                columns={isAll ? serviceColumnsAllNamespaces : serviceColumns}
                keyExtractor={serviceKey}
                itemName={SERVICE_NOUN}
                searchValue={serviceSearchText}
                searchPlaceholder="Search services…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={serviceRowLabel}
                empty={{
                    icon: Network,
                    title: isAll ? 'No services in this cluster' : `No services in ${namespace}`,
                    description: isAll
                        ? 'A service gives a group of pods one stable address. None exist yet.'
                        : 'A service gives a group of pods one stable address. None exist in this namespace.',
                    action: isAll ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <ServiceDetailSheet
                service={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
