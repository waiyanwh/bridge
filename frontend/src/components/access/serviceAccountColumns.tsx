import type { ServiceAccountInfo } from '@/api'
import { ageColumn, nameColumn, withNamespaceColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'

/* How a service account is listed. */

export const SERVICE_ACCOUNT_NOUN = { one: 'service account', other: 'service accounts' }
export const SECRET_NOUN = { one: 'secret', other: 'secrets' }

export const serviceAccountKey = (account: ServiceAccountInfo) => `${account.namespace}/${account.name}`
export const serviceAccountSearchText = (account: ServiceAccountInfo) => `${account.name} ${account.namespace}`
export const serviceAccountRowLabel = (account: ServiceAccountInfo) => `Open details for service account ${account.name}`

export const serviceAccountColumns: Column<ServiceAccountInfo>[] = [
    nameColumn<ServiceAccountInfo>(),
    {
        key: 'secretsCount',
        header: 'Secrets',
        width: '7.5rem',
        align: 'right',
        sortable: true,
        className: 'tabular-nums text-muted-foreground',
        title: (account) => `${account.secretsCount ?? 0} referenced in the service account`,
        render: (account) => account.secretsCount ?? 0,
    },
    ageColumn<ServiceAccountInfo>(),
]

export const serviceAccountColumnsAllNamespaces = withNamespaceColumn(serviceAccountColumns)
