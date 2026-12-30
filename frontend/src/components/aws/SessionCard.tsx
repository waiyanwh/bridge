import { useId, useState } from 'react'
import { SSO_LOGIN_REQUIRED, isApiError, type BridgeContextMapping, type BridgeSession } from '@/api'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { InlineAlert } from '@/components/ui/state'
import { StatusDot } from '@/components/ui/status-dot'
import { toast } from '@/components/ui/toast'
import { useDeviceAuthorization, useSyncBridgeSession } from '@/hooks'
import { formatCount, formatDateTime } from '@/lib/format'
import { AccountList, type RoleChoice } from './AccountList'
import { DeviceAuthorizationView } from './DeviceAuthorizationView'
import { FailedAccounts } from './FailedAccounts'
import { clusterNames, describeSession, formatSpan, parseTime, renewalHint } from './model'
import { RemoveSessionDialog } from './RemoveSessionDialog'
import { reportBackgroundSync } from './reportBackgroundSync'

interface SessionCardProps {
    session: BridgeSession
    /** Mappings that take their role from this session. */
    mappings: BridgeContextMapping[]
    /** The current time, shared by all cards so they tick together. */
    now: number
    /** When Bridge last reported the sign-in state of the sessions. */
    checkedAt: number
    onChooseRole: (choice: RoleChoice) => void
}

/** One AWS SSO session: whether it is signed in and until when, what can be done with it, and its accounts. */
export function SessionCard({ session, mappings, now, checkedAt, onChooseRole }: SessionCardProps) {
    const titleId = useId()
    const status = describeSession(session, now, checkedAt)
    const signedIn = status.state === 'signed-in' || status.state === 'expiring'
    const hint = renewalHint(session, status)
    const sync = useSyncBridgeSession()
    const auth = useDeviceAuthorization({ onBackgroundResult: reportBackgroundSync })
    const [signInOpen, setSignInOpen] = useState(false)
    const [removeOpen, setRemoveOpen] = useState(false)

    // Called from click handlers and mutation callbacks only, never from an effect: asking AWS for a
    // code registers a client there, which must happen once per deliberate action.
    const beginSignIn = () => {
        sync.reset()
        setSignInOpen(true)
        void auth.start({ sessionName: session.name, startUrl: session.startUrl, region: session.region, isNew: false })
    }

    const closeSignIn = () => {
        // Stops the polling. An account sync that has already started carries on and reports with a toast.
        auth.stop()
        setSignInOpen(false)
    }

    const syncAccounts = () => {
        sync.mutate(session.name, {
            onSuccess: (result) => {
                toast.success('Accounts synced', {
                    description: `${session.name} has ${formatCount(result.accountsCount, { one: 'account', other: 'accounts' })}.`,
                })
            },
            onError: (error) => {
                // The sign-in ran out since the list was loaded: go straight to signing in again.
                if (isApiError(error) && error.code === SSO_LOGIN_REQUIRED) beginSignIn()
            },
        })
    }

    const synced = parseTime(session.lastSynced)
    const blocked = signedIn ? [] : mappings
    const failedAccounts = sync.data?.failedAccounts ?? []
    const syncFailed = sync.isError && !(isApiError(sync.error) && sync.error.code === SSO_LOGIN_REQUIRED)

    return (
        <section aria-labelledby={titleId} className="min-w-0 rounded-lg border bg-card text-card-foreground">
            <div className="flex flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                    <h2 id={titleId} className="truncate text-base font-semibold" title={session.name}>{session.name}</h2>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground" title={session.startUrl}>
                        <span className="font-mono">{session.startUrl}</span>
                    </p>
                    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                        <StatusDot tone={status.tone} label={status.label} />
                        {status.detail ? <span className="tabular-nums text-muted-foreground">{status.detail}</span> : null}
                    </div>
                    {hint ? <p className="mt-1 text-xs text-muted-foreground">{hint}</p> : null}
                    <p className="mt-1 text-xs text-muted-foreground">
                        Identity Center in <span className="font-mono">{session.region}</span>
                        {' · '}
                        {synced !== null ? (
                            <span className="tabular-nums" title={formatDateTime(session.lastSynced) || undefined}>
                                Accounts synced {formatSpan(now - synced)} ago
                            </span>
                        ) : 'Accounts never synced'}
                    </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {signedIn ? (
                        <>
                            <Button variant="outline" size="sm" onClick={syncAccounts} loading={sync.isPending}>Sync accounts</Button>
                            {hint ? <Button variant="outline" size="sm" onClick={beginSignIn}>Sign in again</Button> : null}
                        </>
                    ) : (
                        <Button size="sm" onClick={beginSignIn}>{status.state === 'expired' ? 'Sign in again' : 'Sign in'}</Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => setRemoveOpen(true)} aria-label={`Remove the session ${session.name}`}>Remove</Button>
                </div>
            </div>

            {blocked.length > 0 || syncFailed || failedAccounts.length > 0 ? (
                <div className="grid gap-2 px-4 pb-3.5">
                    {blocked.length > 0 ? (
                        <InlineAlert tone="warning">
                            Bridge cannot connect to {formatCount(blocked.length, { one: 'cluster', other: 'clusters' })} that{' '}
                            {blocked.length === 1 ? 'uses' : 'use'} a role from this session until you sign in:{' '}
                            <span className="[overflow-wrap:anywhere]">
                                {clusterNames(blocked)}
                            </span>
                        </InlineAlert>
                    ) : null}
                    {syncFailed ? <InlineAlert>Couldn't sync the accounts: {sync.error.message}</InlineAlert> : null}
                    <FailedAccounts accounts={failedAccounts} />
                </div>
            ) : null}

            <AccountList session={session} mappings={mappings} onChooseRole={onChooseRole} />

            <Dialog open={signInOpen} onOpenChange={(next) => (next ? undefined : closeSignIn())}>
                <DialogContent className="max-w-md">
                    {auth.state.status !== 'idle' ? (
                        <DeviceAuthorizationView
                            state={auth.state}
                            sessionName={session.name}
                            onCancel={closeSignIn}
                            onClose={closeSignIn}
                            onRestart={beginSignIn}
                            onRetrySync={auth.retrySync}
                        />
                    ) : null}
                </DialogContent>
            </Dialog>
            <RemoveSessionDialog open={removeOpen} onOpenChange={setRemoveOpen} session={session} mappings={mappings} />
        </section>
    )
}
