import { useEffect, useState } from 'react'
import { Capacity } from '@/components/dashboard/Capacity'
import { ClusterFacts } from '@/components/dashboard/ClusterFacts'
import { HealthSummary } from '@/components/dashboard/HealthSummary'
import { recallShape, rememberShape, shapeOf } from '@/components/dashboard/overviewShape'
import { RecentWarnings, useRecentWarnings } from '@/components/dashboard/RecentWarnings'
import { ResourceLinks } from '@/components/dashboard/ResourceLinks'
import { PageHeader, RefreshButton } from '@/components/ui/page-header'
import { StaleNotice } from '@/components/ui/state'
import { useActiveContext } from '@/context/ClusterContext'
import { useDashboardStats } from '@/hooks'

/** The cluster at a glance. Each card handles its own loading and failure, so one failed request never blanks the page. */
export function Home() {
    const stats = useDashboardStats()
    const warnings = useRecentWarnings()
    const context = useActiveContext() ?? ''
    const [expected] = useState(() => recallShape(context))

    useEffect(() => {
        if (stats.data) rememberShape(context, shapeOf(stats.data))
    }, [context, stats.data])

    return (
        <div>
            <PageHeader
                title="Overview"
                description="Cluster health, capacity and recent warnings."
                actions={<RefreshButton onRefresh={() => Promise.all([stats.refetch(), warnings.refetch()])} />}
            />
            {stats.data !== undefined && stats.isError ? (
                <StaleNotice className="mb-4" error={stats.error} onRetry={() => void stats.refetch()} isRetrying={stats.isFetching}>
                    Health, capacity and counts may be out of date. The last refresh failed:
                </StaleNotice>
            ) : null}
            {/* Two columns in reading order: what is wrong first, then how full, then where to go. */}
            <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
                <div className="grid min-w-0 gap-4">
                    <HealthSummary query={stats} expected={expected.attention} />
                    <RecentWarnings query={warnings} />
                </div>
                <div className="grid min-w-0 gap-4">
                    <Capacity query={stats} expectedNote={expected.capacityNote} />
                    <ResourceLinks stats={stats.data} isLoading={stats.isPending} />
                    <ClusterFacts />
                </div>
            </div>
        </div>
    )
}
