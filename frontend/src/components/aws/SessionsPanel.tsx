import { useState } from 'react'
import { Cloud, Plus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState, InlineAlert } from '@/components/ui/state'
import { useBridgeContextMappings, useBridgeSessions } from '@/hooks'
import type { RoleChoice } from './AccountList'
import { MapRoleDialog } from './MapRoleDialog'
import { mappingsOf, mappingsOfSession, sessionsOf } from './model'
import { SessionCard } from './SessionCard'
import { useNow } from './useNow'

/** The AWS SSO sessions Bridge has, each with its sign-in state and accounts. */
export function SessionsPanel({ onAddSession }: { onAddSession: () => void }) {
    const sessionsQuery = useBridgeSessions()
    const mappingsQuery = useBridgeContextMappings()
    // One clock for every card, coarse enough that nothing on the page visibly ticks.
    const now = useNow(30_000)
    const [choice, setChoice] = useState<RoleChoice | null>(null)
    const [mapOpen, setMapOpen] = useState(false)

    if (sessionsQuery.data === undefined) {
        if (sessionsQuery.isError) {
            return (
                <ErrorState
                    title="Couldn't load the AWS SSO sessions"
                    message={sessionsQuery.error.message}
                    onRetry={() => void sessionsQuery.refetch()}
                    isRetrying={sessionsQuery.isFetching}
                />
            )
        }
        return (
            <div className="grid gap-4" aria-busy="true" aria-label="Loading AWS SSO sessions">
                {[0, 1].map((card) => <SessionCardSkeleton key={card} />)}
            </div>
        )
    }

    const sessions = sessionsOf(sessionsQuery.data)
    const mappings = mappingsOf(mappingsQuery.data)

    if (sessions.length === 0) {
        return (
            <EmptyState
                icon={Cloud}
                title="No AWS SSO sessions"
                description="Add a session to sign in to AWS IAM Identity Center. Bridge then lists your accounts and roles, and can use one of them for each EKS cluster."
                action={
                    <Button size="sm" onClick={onAddSession}>
                        <Plus className="h-4 w-4" aria-hidden="true" />
                        Add session
                    </Button>
                }
                className="rounded-lg border bg-card"
            />
        )
    }

    return (
        <div className="grid gap-4">
            {sessionsQuery.isError ? (
                <InlineAlert
                    tone="warning"
                    action={<Button variant="outline" size="sm" onClick={() => void sessionsQuery.refetch()} loading={sessionsQuery.isFetching}>Retry</Button>}
                >
                    This list may be out of date. The last refresh failed: {sessionsQuery.error.message}
                </InlineAlert>
            ) : null}
            {mappingsQuery.isError ? (
                // Without the mappings the cards cannot say which clusters depend on a session, which matters before removing one.
                <InlineAlert
                    tone="warning"
                    action={<Button variant="outline" size="sm" onClick={() => void mappingsQuery.refetch()} loading={mappingsQuery.isFetching}>Retry</Button>}
                >
                    Bridge couldn't load the role mappings, so the clusters that use each session may be missing here: {mappingsQuery.error.message}
                </InlineAlert>
            ) : null}
            {sessions.map((session) => (
                <SessionCard
                    key={session.name}
                    session={session}
                    mappings={mappingsOfSession(mappings, session.name)}
                    now={now}
                    checkedAt={sessionsQuery.dataUpdatedAt}
                    onChooseRole={(next) => {
                        setChoice(next)
                        setMapOpen(true)
                    }}
                />
            ))}
            <MapRoleDialog open={mapOpen} onOpenChange={setMapOpen} choice={choice} />
        </div>
    )
}

/** The header of a session card and three account rows, at their real heights. */
function SessionCardSkeleton() {
    return (
        <div className="rounded-lg border bg-card">
            <div className="px-4 py-3.5">
                <div className="flex h-6 items-center"><Skeleton className="h-5 w-40" /></div>
                <div className="mt-0.5 flex h-4 items-center"><Skeleton className="h-3 w-72 max-w-full" /></div>
                <div className="mt-2 flex h-5 items-center"><Skeleton className="h-4 w-52 max-w-full" /></div>
                <div className="mt-1 flex h-4 items-center"><Skeleton className="h-3 w-64 max-w-full" /></div>
            </div>
            <div className="border-t px-4 py-2.5"><div className="flex h-4 items-center"><Skeleton className="h-3 w-24" /></div></div>
            {[0, 1, 2].map((row) => (
                <div key={row} className="flex h-12 items-center justify-between gap-3 border-t px-4">
                    <Skeleton className="h-4 w-56 max-w-[60%]" />
                    <Skeleton className="h-3 w-14" />
                </div>
            ))}
        </div>
    )
}
