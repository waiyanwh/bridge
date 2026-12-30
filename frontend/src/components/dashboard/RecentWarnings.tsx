import { CheckCircle2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import { isApiError } from '@/api'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState, StaleNotice } from '@/components/ui/state'
import { StatusDot } from '@/components/ui/status-dot'
import { ALL_NAMESPACES, useActiveNamespace, useEvents } from '@/hooks'
import { formatCount, formatNumber } from '@/lib/format'
import { DashboardCard } from './DashboardCard'
import { newestWarnings, type WarningRow } from './warnings'

/** How many warnings the overview shows; the Events page has the rest. */
const SHOWN = 5

/** Warning events of the whole cluster. Owned by the page, so its Refresh button reaches them too. */
export function useRecentWarnings() {
    return useEvents('', 'type=Warning')
}

/** The newest warning events of the cluster, across all namespaces. */
export function RecentWarnings({ query }: { query: ReturnType<typeof useRecentWarnings> }) {
    const { setNamespace } = useActiveNamespace()
    const events = query.data?.events ?? []
    const total = events.length

    let body
    if (query.data === undefined && query.isError) {
        // Someone limited to a few namespaces may not list events across all of them. Retrying cannot
        // help there, but the Events page can show one namespace at a time.
        const forbidden = isApiError(query.error) && query.error.status === 403
        body = forbidden ? (
            <EmptyState
                size="sm"
                title="Cluster-wide warnings are not available"
                description="Your access does not include listing events in every namespace. The Events page shows one namespace at a time."
                action={<Button asChild variant="outline" size="sm"><Link to="/events">Open Events</Link></Button>}
            />
        ) : (
            <ErrorState
                size="sm"
                title="Couldn't load warnings"
                error={query.error}
                onRetry={() => void query.refetch()}
                isRetrying={query.isFetching}
            />
        )
    } else if (query.data === undefined) {
        body = <RowsSkeleton />
    } else if (total === 0) {
        body = (
            <EmptyState
                size="sm"
                icon={CheckCircle2}
                title="No warnings"
                description="Kubernetes keeps events for about an hour, and none of them is a warning."
            />
        )
    } else {
        body = (
            <>
                {query.isError ? (
                    <div className="border-b px-4 py-3">
                        <StaleNotice error={query.error}>These warnings may be out of date. The last refresh failed:</StaleNotice>
                    </div>
                ) : null}
                <ul className="divide-y">
                    {newestWarnings(events, SHOWN).map((row) => <WarningItem key={row.key} row={row} />)}
                </ul>
                <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 border-t px-4 py-2 text-xs tabular-nums text-muted-foreground">
                    {total > SHOWN ? `Newest ${SHOWN} of ${formatCount(total, { one: 'warning', other: 'warnings' })}` : formatCount(total, { one: 'warning', other: 'warnings' })}
                    {/* The Events page lists the selected namespace; without this it could open empty right after this list. */}
                    <Link
                        to="/events"
                        onClick={() => setNamespace(ALL_NAMESPACES)}
                        className="inline-flex items-center rounded-sm py-1 text-sm font-medium text-primary [@media(pointer:coarse)]:min-h-11 underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                        View events in all namespaces
                    </Link>
                </div>
            </>
        )
    }

    return <DashboardCard title="Recent warnings">{body}</DashboardCard>
}

/** Every row has the same height whatever its message, so the list does not move as warnings come and go. */
function WarningItem({ row: { event, object, seenAt } }: { row: WarningRow }) {
    const where = event.objectNs ? `${object} in ${event.objectNs}` : object
    return (
        <li className="px-4 py-3">
            <div className="flex h-5 items-center gap-x-3">
                <StatusDot tone="warning" label={event.reason || 'Warning'} className="min-w-0" />
                {event.count > 1 ? (
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">×{formatNumber(event.count)}</span>
                ) : null}
                <span className="ml-auto shrink-0 text-xs tabular-nums text-muted-foreground" title={seenAt || undefined}>
                    {event.lastSeenAge ? `${event.lastSeenAge} ago` : ''}
                </span>
            </div>
            <p className="mt-1 truncate font-mono text-xs leading-4 text-muted-foreground" title={where}>
                {object}
                {event.objectNs ? <span className="font-sans"> in {event.objectNs}</span> : null}
            </p>
            <p className="mt-1 line-clamp-2 min-h-10 text-sm leading-5 [overflow-wrap:anywhere]" title={event.message || undefined}>
                {event.message || <span className="text-muted-foreground">No message</span>}
            </p>
        </li>
    )
}

/** Five rows and the footer, at their real heights. */
function RowsSkeleton() {
    return (
        <div aria-busy="true" aria-label="Loading warnings">
            <ul className="divide-y">
                {Array.from({ length: SHOWN }, (_, index) => (
                    <li key={index} className="px-4 py-3">
                        <div className="flex h-5 items-center justify-between gap-3">
                            <Skeleton className="h-4 w-32" />
                            <Skeleton className="h-3 w-12" />
                        </div>
                        <div className="mt-1 flex h-4 items-center"><Skeleton className="h-3 w-48 max-w-full" /></div>
                        <div className="mt-1 flex h-10 flex-col justify-center gap-2">
                            <Skeleton className="h-3 w-full" />
                            <Skeleton className="h-3 w-2/3" />
                        </div>
                    </li>
                ))}
            </ul>
            <div className="flex min-h-11 items-center border-t px-4 py-2"><Skeleton className="h-3 w-32" /></div>
        </div>
    )
}
