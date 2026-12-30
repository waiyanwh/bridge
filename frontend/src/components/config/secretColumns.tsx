import { ageColumn, nameColumn, TextOrDash, withNamespaceColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { formatNumber } from '@/lib/format'
import type { SecretInfo } from '@/types'

/*
 * How a secret is listed: metadata only. Values are never part of a list or of these columns.
 * Module constants on purpose: the table memoises its rows on the column array.
 */

export const SECRET_NOUN = { one: 'secret', other: 'secrets' }
export const secretKey = (secret: SecretInfo) => `${secret.namespace}/${secret.name}`
export const secretSearchText = (secret: SecretInfo) =>
    `${secret.name} ${secret.namespace} ${secret.type} ${(secret.keys ?? []).join(' ')}`
export const secretRowLabel = (secret: SecretInfo) => `Open details for secret ${secret.name}`

const keyCount = (secret: SecretInfo) => secret.keys?.length ?? 0

const typeColumn: Column<SecretInfo> = {
    key: 'type',
    header: 'Type',
    width: '26%',
    hideBelow: 'sm',
    sortable: true,
    className: 'font-mono text-[0.8125rem] text-muted-foreground',
    title: (secret) => secret.type || undefined,
    render: (secret) => <TextOrDash value={secret.type} />,
}

const keysColumn: Column<SecretInfo> = {
    key: 'keys',
    header: 'Keys',
    width: '5.5rem',
    align: 'right',
    sortable: true,
    sortingFn: (a, b) => keyCount(a) - keyCount(b),
    render: (secret) => (
        <span className={keyCount(secret) === 0 ? 'tabular-nums text-muted-foreground' : 'tabular-nums'}>
            {formatNumber(keyCount(secret))}
        </span>
    ),
}

export const secretColumns: Column<SecretInfo>[] = [
    nameColumn<SecretInfo>(), typeColumn, keysColumn, ageColumn<SecretInfo>(),
]

/** With Namespace added, for lists that span namespaces. The others give way to it sooner, so the name stays readable. */
export const secretColumnsAllNamespaces = withNamespaceColumn<SecretInfo>([
    nameColumn(), { ...typeColumn, hideBelow: 'md' }, keysColumn, ageColumn(),
])
