import { Layers } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import {
    DEPLOYMENT_NOUN,
    DeploymentDetailSheet,
    deploymentColumns,
    deploymentColumnsAllNamespaces,
    deploymentKey,
    deploymentRowLabel,
    deploymentSearchText,
} from '@/components/workloads'
import { ALL_NAMESPACES, useActiveNamespace, useDeployments, useUrlDetailSelection } from '@/hooks'

export function DeploymentsPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const query = useDeployments(apiNamespace)
    const deployments = query.data?.deployments
    const selection = useUrlDetailSelection(deployments, deploymentKey)

    return (
        <>
            <PageHeader
                title="Deployments"
                description={`Stateless workloads and their rollouts ${scope}.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={deployments}
                query={query}
                columns={isAll ? deploymentColumnsAllNamespaces : deploymentColumns}
                keyExtractor={deploymentKey}
                itemName={DEPLOYMENT_NOUN}
                searchValue={deploymentSearchText}
                searchPlaceholder="Search deployments…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={deploymentRowLabel}
                empty={{
                    icon: Layers,
                    title: isAll ? 'No deployments in this cluster' : `No deployments in ${namespace}`,
                    description: isAll
                        ? 'Nothing is deployed in any namespace of this cluster.'
                        : 'Nothing is deployed in this namespace.',
                    action: isAll ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <DeploymentDetailSheet
                deployment={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
