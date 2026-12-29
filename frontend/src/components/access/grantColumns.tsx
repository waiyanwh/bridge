import type { BridgeAccessUser } from '@/api'
import { Dash, nameColumn, namespaceColumn } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { StatusDot } from '@/components/ui/status-dot'
import { formatDateTime } from '@/lib/format'
import { expiryLabel, expirySortValue, expiryTone, formatAge, grantExpiry, parseGrantTime } from './grants'
import { useMinuteClock } from './useMinuteClock'

/* How a team access grant is listed. */

export const grantSearchText = (grant: BridgeAccessUser) => `${grant.name} ${grant.namespace} ${grant.username ?? ''}`
export const grantRowLabel = (grant: BridgeAccessUser) => `Open details for access grant ${grant.name}`

/** When a grant ends, as a date in the reader's time zone; words when it has no usable date. */
export function expiresAtText(grant: Pick<BridgeAccessUser, 'expiresAt'>): string {
    if (!grant.expiresAt) return 'Never'
    return parseGrantTime(grant.expiresAt) === null ? 'Unreadable' : formatDateTime(grant.expiresAt)
}

/**
 * State and time left: "Expiring soon · 45m left". It reads the minute clock itself, so it keeps
 * counting down without the row, or the table, rendering again.
 */
export function GrantStatus({ grant, className }: { grant: Pick<BridgeAccessUser, 'expiresAt'>; className?: string }) {
    const expiry = grantExpiry(grant, useMinuteClock())
    return <StatusDot tone={expiryTone(expiry)} label={expiryLabel(expiry)} className={className} />
}

/** Time since the grant was created, in the form the other lists use. */
export function GrantAge({ grant }: { grant: Pick<BridgeAccessUser, 'createdAt'> }) {
    const now = useMinuteClock()
    const created = parseGrantTime(grant.createdAt)
    if (created === null) return <Dash />
    return <>{formatAge(now - created)}</>
}

export const grantColumns: Column<BridgeAccessUser>[] = [
    nameColumn<BridgeAccessUser>(),
    // Always shown: grants are listed for the whole cluster, whatever namespace is selected elsewhere.
    namespaceColumn<BridgeAccessUser>(),
    {
        key: 'status',
        header: 'Status',
        width: '15rem',
        sortable: true,
        sortingFn: (a, b) => expirySortValue(a) - expirySortValue(b),
        title: (grant) => (grant.expiresAt ? `Expires ${expiresAtText(grant)}` : 'Never expires'),
        render: (grant) => <GrantStatus grant={grant} />,
    },
    {
        key: 'expiresAt',
        header: 'Expires',
        width: '12rem',
        // The date repeats what Status says in words, so it is the first to go.
        hideBelow: 'lg',
        sortable: true,
        sortingFn: (a, b) => expirySortValue(a) - expirySortValue(b),
        className: 'tabular-nums text-muted-foreground',
        title: expiresAtText,
        render: expiresAtText,
    },
    {
        key: 'age',
        header: 'Age',
        width: '5.5rem',
        hideBelow: 'md',
        sortable: true,
        // Ascending is newest first, like every other Age column.
        sortingFn: (a, b) => (parseGrantTime(b.createdAt) ?? 0) - (parseGrantTime(a.createdAt) ?? 0),
        className: 'tabular-nums text-muted-foreground',
        title: (grant) => formatDateTime(createdAtIso(grant)) || undefined,
        render: (grant) => <GrantAge grant={grant} />,
    },
]

/** `createdAt` as an ISO string `formatDateTime` can read, or `''`. */
export function createdAtIso(grant: Pick<BridgeAccessUser, 'createdAt'>): string {
    const created = parseGrantTime(grant.createdAt)
    return created === null ? '' : new Date(created).toISOString()
}

/** Soonest to end first: expired grants, then the ones about to expire. */
export const grantDefaultSort = { key: 'status', direction: 'asc' } as const
