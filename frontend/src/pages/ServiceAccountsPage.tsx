import { UserRound } from 'lucide-react'
import {
    SERVICE_ACCOUNT_NOUN,
    ServiceAccountDetailSheet,
    serviceAccountColumns,
    serviceAccountColumnsAllNamespaces,
    serviceAccountKey,
    serviceAccountRowLabel,
    serviceAccountSearchText,
} from '@/components/access'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { ALL_NAMESPACES, useActiveNamespace, useServiceAccounts, useUrlDetailSelection } from '@/hooks'

export function ServiceAccountsPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const query = useServiceAccounts(apiNamespace)
    const accounts = query.data?.serviceAccounts
    const selection = useUrlDetailSelection(accounts, serviceAccountKey)

    return (
        <>
            <PageHeader
                title="Service Accounts"
                description={`Identities that workloads and automation use to call the Kubernetes API, listed ${scope}.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={accounts}
                query={query}
                columns={isAll ? serviceAccountColumnsAllNamespaces : serviceAccountColumns}
                keyExtractor={serviceAccountKey}
                itemName={SERVICE_ACCOUNT_NOUN}
                searchValue={serviceAccountSearchText}
                searchPlaceholder="Search service accounts…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={serviceAccountRowLabel}
                empty={{
                    icon: UserRound,
                    title: isAll ? 'No service accounts in this cluster' : `No service accounts in ${namespace}`,
                    description: 'Kubernetes normally creates one named default in every namespace.',
                    action: isAll ? undefined : (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ),
                }}
            />

            <ServiceAccountDetailSheet
                account={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
