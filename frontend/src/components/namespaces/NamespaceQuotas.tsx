import { Gauge } from 'lucide-react'
import type { ResourceQuotaInfo } from '@/api'
import { QueryBoundary } from '@/components/resource'
import { Progress } from '@/components/ui/progress'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/ui/state'
import { useResourceQuotas } from '@/hooks'
import type { StatusTone } from '@/lib/status'
import { cn } from '@/lib/utils'
import { describeUsage, usageGroups, type QuotaUsage } from './quotaUsage'

const BAR_TONE: Record<StatusTone, string> = {
    success: 'bg-status-success',
    warning: 'bg-status-warning',
    danger: 'bg-status-danger',
    info: 'bg-status-info',
    neutral: 'bg-status-neutral',
}

const TEXT_TONE: Record<StatusTone, string> = {
    success: 'text-muted-foreground',
    warning: 'text-status-warning',
    danger: 'text-status-danger',
    info: 'text-muted-foreground',
    neutral: 'text-muted-foreground',
}

function UsageMeter({ usage, quotaName }: { usage: QuotaUsage; quotaName: string }) {
    const { tone, text } = describeUsage(usage)
    const used = usage.uncounted ? '–' : usage.used
    return (
        <div className="min-w-0">
            {/* Names of custom resources and storage classes are unbounded: a long one gets its own lines, uncut. */}
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <dt className="min-w-0 text-sm text-muted-foreground [overflow-wrap:anywhere]" title={usage.name}>{usage.label}</dt>
                <dd className="ml-auto shrink-0 whitespace-nowrap text-sm tabular-nums">
                    <span className="font-medium">{used}</span>
                    <span className="text-muted-foreground"> of {usage.hard}</span>
                </dd>
            </div>
            <Progress
                value={usage.uncounted && !usage.noneAllowed ? 0 : usage.percent}
                className="mt-2"
                indicatorClassName={BAR_TONE[tone]}
                label={`${usage.label} used of quota ${quotaName}`}
            />
            <p className={cn('mt-1 text-xs tabular-nums', TEXT_TONE[tone])}>
                {text}
            </p>
        </div>
    )
}

const PLACEHOLDER_GROUPS = [2, 1]

/** The most common quota (CPU, memory and pods), drawn as placeholders in the layout of the real one. */
function QuotaPlaceholder({ className }: { className?: string }) {
    return (
        <div className={cn('p-4', className)} aria-hidden="true">
            <div className="flex h-[1.21875rem] items-center"><Skeleton className="h-4 w-32" /></div>
            {PLACEHOLDER_GROUPS.map((meters, group) => (
                <div key={group} className="mt-3">
                    <div className="flex h-4 items-center"><Skeleton className="h-3 w-16" /></div>
                    <div className="mt-2 grid gap-x-8 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
                        {Array.from({ length: meters }, (_, meter) => (
                            <div key={meter} className="flex h-14 flex-col justify-between">
                                <Skeleton className="h-4 w-2/3" />
                                <Skeleton className="h-2 w-full" />
                                <Skeleton className="h-3 w-1/4" />
                            </div>
                        ))}
                    </div>
                </div>
            ))}
        </div>
    )
}

function QuotaList({ quotas }: { quotas: ResourceQuotaInfo[] }) {
    if (quotas.length === 0) {
        return (
            // Stacked on an invisible placeholder, which gives both the same height: the tabs below must not move.
            <div className="grid rounded-lg border bg-surface">
                <QuotaPlaceholder className="invisible col-start-1 row-start-1" />
                <EmptyState
                    className="col-start-1 row-start-1"
                    size="sm"
                    icon={Gauge}
                    title="No resource quota applies here"
                    description="Workloads in this namespace can use whatever the cluster has free."
                />
            </div>
        )
    }
    return (
        <ul className="space-y-3">
            {quotas.map((quota) => {
                const groups = usageGroups(quota.resources)
                return (
                    <li key={quota.name} className="min-h-[6.5rem] rounded-lg border bg-surface p-4">
                        <h3 className="font-mono text-[0.8125rem] font-medium [overflow-wrap:anywhere]">{quota.name}</h3>
                        {groups.length === 0 ? (
                            <p className="mt-2 text-sm text-muted-foreground">This quota sets no limits.</p>
                        ) : groups.map((group) => (
                            <div key={group.title} className="mt-3">
                                <h4 className="text-xs font-medium text-muted-foreground">{group.title}</h4>
                                <dl className="mt-2 grid gap-x-8 gap-y-4 sm:grid-cols-2 xl:grid-cols-3">
                                    {group.usages.map((usage) => <UsageMeter key={usage.name} usage={usage} quotaName={quota.name} />)}
                                </dl>
                            </div>
                        ))}
                    </li>
                )
            })}
        </ul>
    )
}

/** Every resource quota of a namespace, with how much of each limit is used. */
export function NamespaceQuotas({ namespace }: { namespace: string }) {
    const query = useResourceQuotas(namespace)
    return (
        <section aria-labelledby="namespace-quotas-heading" className="mb-6">
            <h2 id="namespace-quotas-heading" className="mb-2 text-sm font-medium">Resource quotas</h2>
            <QueryBoundary
                query={query}
                what="resource quotas"
                skeleton={(
                    <div className="rounded-lg border bg-surface" role="status" aria-label="Loading resource quotas">
                        <QuotaPlaceholder />
                    </div>
                )}
            >
                {(data) => <QuotaList quotas={data.quotas} />}
            </QueryBoundary>
        </section>
    )
}
