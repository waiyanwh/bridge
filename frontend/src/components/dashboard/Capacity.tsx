import { QueryBoundary } from '@/components/resource/QueryBoundary'
import type { useDashboardStats } from '@/hooks'
import { DashboardCard } from './DashboardCard'
import { ResourceGauge, ResourceGaugeSkeleton } from './ResourceGauge'
import { usageNote } from './usage'

const GRID = 'grid gap-x-6 gap-y-5 px-4 py-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2'

const NOTE = 'border-t px-4 py-3 text-xs leading-5 text-muted-foreground'

interface CapacityProps {
    query: ReturnType<typeof useDashboardStats>
    /** The note to reserve space for while loading, or `''`. */
    expectedNote: string
}

/** How full the cluster is: CPU and memory in use against what the nodes can provide. */
export function Capacity({ query, expectedNote }: CapacityProps) {
    return (
        <DashboardCard title="Capacity">
            <QueryBoundary
                query={query}
                what="capacity"
                skeleton={
                    <div aria-busy="true" aria-label="Loading capacity">
                        <div className={GRID}>
                            <ResourceGaugeSkeleton kind="cpu" />
                            <ResourceGaugeSkeleton kind="memory" />
                        </div>
                        {expectedNote ? <p className={NOTE}><span className="invisible">{expectedNote}</span></p> : null}
                    </div>
                }
            >
                {(stats) => {
                    const note = usageNote(stats)
                    return (
                        <>
                            <div className={GRID}>
                                <ResourceGauge kind="cpu" usage={stats.cpu} />
                                <ResourceGauge kind="memory" usage={stats.memory} />
                            </div>
                            {note ? <p className={NOTE}>{note}</p> : null}
                        </>
                    )
                }}
            </QueryBoundary>
        </DashboardCard>
    )
}
