import type { ReactNode } from 'react'
import { ExternalLink, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { CopyButton } from '@/components/ui/copy-button'
import { DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { InlineAlert } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import type { DeviceAuthorizationState } from '@/hooks'
import { formatCount } from '@/lib/format'
import { openExternal } from '@/lib/shell'
import { FailedAccounts } from './FailedAccounts'
import { parseHttpUrl } from './model'
import { useNow } from './useNow'

interface DeviceAuthorizationViewProps {
    /** Any state but `idle`: the owner shows its own form (or nothing) while idle. */
    state: Exclude<DeviceAuthorizationState, { status: 'idle' }>
    sessionName: string
    /** Stops waiting and closes. */
    onCancel: () => void
    /** Asks AWS for a new code. */
    onRestart: () => void
    onRetrySync: () => void
    /** Closes after the flow has ended, or while the account list is still loading. */
    onClose: () => void
    /** For the start-of-flow error of a new session: back to the form to correct the address or region. */
    onEdit?: () => void
}

/**
 * The AWS device sign-in as the content of a dialog: the code to approve, what Bridge is waiting
 * for, and how it ended. Shows only what the user needs to type or check: the one-time user code
 * and the AWS address. The device code and client secret never leave the backend.
 */
export function DeviceAuthorizationView({ state, sessionName, onCancel, onRestart, onRetrySync, onClose, onEdit }: DeviceAuthorizationViewProps) {
    switch (state.status) {
        case 'starting':
            return (
                <Step
                    title="Sign in to AWS"
                    description="Asking AWS for a one-time sign-in code."
                    footer={<Button variant="outline" onClick={onCancel}>Cancel</Button>}
                >
                    <div className="rounded-lg border bg-surface px-4 py-4" aria-busy="true" aria-label="Loading the sign-in code">
                        <Skeleton className="h-4 w-24" />
                        <div className="mt-2 flex h-10 items-center"><Skeleton className="h-8 w-44" /></div>
                    </div>
                </Step>
            )
        case 'waiting':
            return <Waiting state={state} sessionName={sessionName} onCancel={onCancel} />
        case 'syncing':
            return (
                <Step
                    title="Signed in to AWS"
                    description={<>Loading the accounts and roles of <Name>{sessionName}</Name>.</>}
                    footer={<Button variant="outline" onClick={onClose}>Close</Button>}
                >
                    <Progress>
                        Bridge asks AWS for every account and role you can use. With many accounts this takes a while; it carries on if you close this window.
                    </Progress>
                </Step>
            )
        case 'done':
            return (
                <Step
                    title="Signed in to AWS"
                    description={
                        <>
                            <Name>{sessionName}</Name> is ready with {formatCount(state.accountsCount, { one: 'account', other: 'accounts' })}.
                            Choose a role for each EKS cluster from the session's account list.
                        </>
                    }
                    footer={<Button onClick={onClose} autoFocus>Done</Button>}
                >
                    <FailedAccounts accounts={state.failedAccounts} />
                    {state.accountsCount === 0 && state.failedAccounts.length === 0 ? (
                        <InlineAlert tone="warning">
                            AWS listed no accounts for this sign-in. Check that your user is assigned to accounts in IAM Identity Center, then sync the session.
                        </InlineAlert>
                    ) : null}
                </Step>
            )
        case 'expired':
            return (
                <Step
                    title="The sign-in code expired"
                    description="The sign-in was not approved in time, so Bridge stopped waiting. Nothing was changed."
                    footer={
                        <>
                            <Button variant="outline" onClick={onClose}>Close</Button>
                            <Button onClick={onRestart}>Get a new code</Button>
                        </>
                    }
                />
            )
        case 'error':
            if (state.stage === 'sync') {
                return (
                    <Step
                        title="Signed in, but the accounts didn't load"
                        description={<>The AWS sign-in for <Name>{sessionName}</Name> worked. Loading its accounts and roles failed.</>}
                        footer={
                            <>
                                <Button variant="outline" onClick={onClose}>Close</Button>
                                <Button onClick={onRetrySync}>Try again</Button>
                            </>
                        }
                    >
                        <InlineAlert>{state.message}</InlineAlert>
                    </Step>
                )
            }
            return (
                <Step
                    title={state.stage === 'start' ? "Couldn't start the AWS sign-in" : "The AWS sign-in didn't complete"}
                    description={
                        state.stage === 'start'
                            ? 'AWS did not issue a sign-in code. Check the start URL and the region, then try again.'
                            : 'Bridge stopped waiting. Nothing was changed.'
                    }
                    footer={
                        <>
                            <Button variant="outline" onClick={onClose}>Close</Button>
                            {state.stage === 'start' && onEdit ? <Button variant="outline" onClick={onEdit}>Edit details</Button> : null}
                            <Button onClick={onRestart}>{state.stage === 'start' ? 'Try again' : 'Get a new code'}</Button>
                        </>
                    }
                >
                    <InlineAlert>{state.message}</InlineAlert>
                </Step>
            )
    }
}

function Step({ title, description, footer, children }: { title: string; description: ReactNode; footer: ReactNode; children?: ReactNode }) {
    return (
        // One column that may shrink: a long host name is cut off instead of widening the dialog.
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
            <DialogHeader>
                <DialogTitle>{title}</DialogTitle>
                <DialogDescription>{description}</DialogDescription>
            </DialogHeader>
            {children}
            <DialogFooter>{footer}</DialogFooter>
        </div>
    )
}

function Name({ children }: { children: ReactNode }) {
    return <span className="font-medium text-foreground">{children}</span>
}

/** A line that says what is in progress. Announced once, when it appears. */
function Progress({ children }: { children: ReactNode }) {
    return (
        <p role="status" className="flex items-start gap-2 text-sm text-muted-foreground">
            <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
            <span className="min-w-0">{children}</span>
        </p>
    )
}

function Waiting({
    state,
    sessionName,
    onCancel,
}: {
    state: Extract<DeviceAuthorizationState, { status: 'waiting' }>
    sessionName: string
    onCancel: () => void
}) {
    // Only ever open an http(s) address, whatever the backend sent.
    const url = parseHttpUrl(state.verificationUrl)

    const open = () => {
        if (!url) return
        openExternal(url.href).catch(() => {
            toast.error("Couldn't open the browser", { description: 'Copy the sign-in link and open it yourself.' })
        })
    }

    return (
        <Step
            title="Approve the sign-in in your browser"
            description={<>Open AWS sign-in, check that it shows this code, and approve the request to sign in <Name>{sessionName}</Name>.</>}
            footer={
                <>
                    <Button variant="outline" onClick={onCancel}>Cancel</Button>
                    <Button onClick={open} disabled={!url} autoFocus>
                        <ExternalLink className="h-4 w-4" aria-hidden="true" />
                        Open AWS sign-in
                    </Button>
                </>
            }
        >
            <div className="rounded-lg border bg-surface px-4 py-4">
                <p className="text-xs text-muted-foreground">One-time code</p>
                <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                    <p className="min-w-0 max-w-full select-all font-mono text-3xl font-semibold leading-10 tracking-widest [overflow-wrap:anywhere]">{state.userCode}</p>
                    <CopyButton value={state.userCode} variant="outline" className="shrink-0">Copy code</CopyButton>
                </div>
            </div>

            {url ? (
                <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                        <p className="text-xs text-muted-foreground">Sign-in page</p>
                        <p className="truncate font-mono text-sm" title={url.href}>{url.host}</p>
                    </div>
                    <CopyButton value={url.href} className="shrink-0">Copy link</CopyButton>
                </div>
            ) : (
                <InlineAlert tone="warning">
                    AWS did not return a usable sign-in address. Open the access portal of your organisation and enter the code there.
                </InlineAlert>
            )}

            <div className="flex flex-col gap-2 border-t pt-4 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                <Progress>Waiting for you to approve the sign-in in the browser.</Progress>
                <Countdown expiresAt={state.expiresAt} />
            </div>
        </Step>
    )
}

/** Time left on the code. Not a live region: a screen reader should not read out every second. */
function Countdown({ expiresAt }: { expiresAt: number }) {
    const now = useNow(1000)
    const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000))
    const text = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
    return (
        <p className="shrink-0 text-sm text-muted-foreground sm:text-right">
            Code expires in <span className="font-medium tabular-nums text-foreground">{text}</span>
        </p>
    )
}
