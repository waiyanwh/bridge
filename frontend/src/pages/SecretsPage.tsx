import { KeyRound } from 'lucide-react'
import {
    ChooseNamespace,
    SECRET_NOUN,
    SecretDetailSheet,
    secretColumns,
    secretColumnsAllNamespaces,
    secretKey,
    secretRowLabel,
    secretSearchText,
} from '@/components/config'
import { Button } from '@/components/ui/button'
import { DataTable } from '@/components/ui/data-table'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { ALL_NAMESPACES, CONFIG_LISTS_SPAN_NAMESPACES, useActiveNamespace, useSecrets, useUrlDetailSelection } from '@/hooks'

const DESCRIPTION = 'Credentials, keys and certificates'

export function SecretsPage() {
    const { apiNamespace, namespace, isAll, scope, setNamespace } = useActiveNamespace()
    const canList = !isAll || CONFIG_LISTS_SPAN_NAMESPACES
    // Metadata only: names, types and key names. Values are fetched one secret at a time, on request.
    const query = useSecrets(apiNamespace, { enabled: canList })
    const secrets = query.data?.secrets
    const selection = useUrlDetailSelection(secrets, secretKey)

    if (!canList) {
        return (
            <>
                <PageHeader title="Secrets" description={`${DESCRIPTION}. Values stay hidden until you reveal them.`} />
                <ChooseNamespace icon={KeyRound} what="secrets" />
            </>
        )
    }

    return (
        <>
            <PageHeader
                title="Secrets"
                description={`${DESCRIPTION} ${scope}. Values stay hidden until you reveal them.`}
                actions={<RefreshButton onRefresh={() => query.refetch()} />}
            />

            <DataTable
                data={secrets}
                query={query}
                columns={isAll ? secretColumnsAllNamespaces : secretColumns}
                keyExtractor={secretKey}
                itemName={SECRET_NOUN}
                searchValue={secretSearchText}
                searchPlaceholder="Search secrets…"
                onRowClick={selection.select}
                selectedKey={selection.selectedKey}
                rowLabel={secretRowLabel}
                empty={{
                    icon: KeyRound,
                    title: isAll ? 'No secrets in this cluster' : `No secrets in ${namespace}`,
                    description: 'Secrets hold passwords, tokens and certificates that pods read at start-up.',
                    action: !isAll && CONFIG_LISTS_SPAN_NAMESPACES ? (
                        <Button variant="outline" size="sm" onClick={() => setNamespace(ALL_NAMESPACES)}>
                            Show all namespaces
                        </Button>
                    ) : undefined,
                }}
            />

            <SecretDetailSheet
                // A change of namespace under an open sheet drops revealed values with it.
                key={apiNamespace}
                secret={selection.item}
                open={selection.open}
                onOpenChange={selection.setOpen}
                isGone={selection.isGone}
            />
        </>
    )
}
