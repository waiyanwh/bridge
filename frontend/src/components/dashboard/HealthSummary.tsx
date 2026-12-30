import { AlertTriangle, ChevronRight, Info, XCircle, type LucideIcon } from 'lucide-react'
import { Link } from 'react-router-dom'
import { QueryBoundary } from '@/components/resource/QueryBoundary'
import { Skeleton } from '@/components/ui/skeleton'
import { StatusBadge } from '@/components/ui/status-badge'
import type { useDashboardStats } from '@/hooks'
import { summariseHealth, type AttentionItem } from './clusterHealth'
import { DashboardCard } from './DashboardCard'
import type { OverviewShape } from './overviewShape'

const ITEM_ICON: Record<AttentionItem['tone'], { icon: LucideIcon; className: string; label: string }> = {
    danger: { icon: XCircle, className: 'text-status-danger', label: 'Problem' },
    warning: { icon: AlertTriangle, className: 'text-status-warning', label: 'Warning' },
    info: { icon: Info, className: 'text-status-info', label: 'Note' },
}

interface HealthSummaryProps {
    query: ReturnType<typeof useDashboardStats>
    /** Rows to reserve space for while loading. */
    expected: OverviewShape['attention']
}

/** Is the cluster healthy, and if not, what is wrong and where to look. */
export function HealthSummary({ query, expected }: HealthSummaryProps) {
    const summary = query.data ? summariseHealth(query.data) : undefined
    const badge = summary
        ? <StatusBadge tone={summary.tone} label={summary.label} />
        : <StatusBadge tone="neutral" label={query.isError ? 'Unknown' : 'Checking'} loading={!query.isError} />

    return (
        <DashboardCard title="Health" action={badge}>
            <QueryBoundary query={query} what="cluster health" skeleton={<HealthSkeleton rows={expected} />}>
                {() => summary ? (
                    <>
                        <div className="px-4 py-4">
                            <p className="text-lg font-semibold leading-7 tabular-nums [overflow-wrap:anywhere]">{summary.headline}</p>
                            <p className="mt-0.5 text-sm text-muted-foreground">{summary.detail}</p>
                        </div>
                        {summary.items.length > 0 ? (
                            <ul className="divide-y border-t">
                                {summary.items.map((item) => <AttentionRow key={item.id} item={item} />)}
                            </ul>
                        ) : null}
                    </>
                ) : null}
            </QueryBoundary>
        </DashboardCard>
    )
}

function AttentionRow({ item }: { item: AttentionItem }) {
    const { icon: Icon, className, label } = ITEM_ICON[item.tone]
    return (
        <li>
            <Link
                to={item.to}
                className="flex min-h-11 items-center gap-3 px-4 py-2 text-sm hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
                <Icon className={`h-4 w-4 shrink-0 ${className}`} aria-hidden="true" />
                <span className="min-w-0 flex-1 tabular-nums [overflow-wrap:anywhere]">
                    <span className="sr-only">{label}: </span>
                    {item.text}
                </span>
                <span className="hidden shrink-0 text-muted-foreground sm:inline">{item.action}</span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Link>
        </li>
    )
}

/** A headline, one line under it and the attention rows, at their real heights. */
function HealthSkeleton({ rows }: { rows: OverviewShape['attention'] }) {
    return (
        <div aria-busy="true" aria-label="Loading cluster health">
            <div className="px-4 py-4">
                <div className="flex h-7 items-center"><Skeleton className="h-5 w-56 max-w-full" /></div>
                <div className="mt-0.5 flex h-5 items-center"><Skeleton className="h-4 w-72 max-w-full" /></div>
            </div>
            {rows.length > 0 ? (
                <ul className="divide-y border-t">
                    {rows.map(({ text, action }, index) => (
                        // Laid out like AttentionRow, with its text invisible, so that it wraps the same way.
                        <li key={index} className="flex min-h-11 items-center gap-3 px-4 py-2 text-sm">
                            <Skeleton className="h-4 w-4 shrink-0" />
                            <span className="relative min-w-0 flex-1 tabular-nums [overflow-wrap:anywhere]">
                                <span className="invisible">{text}</span>
                                <Skeleton className="absolute inset-y-0 left-0 my-auto h-4 w-40 max-w-full" />
                            </span>
                            <span className="invisible hidden shrink-0 sm:inline">{action}</span>
                            <span className="h-4 w-4 shrink-0" />
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    )
}
