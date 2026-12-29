import { useEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import type { BridgeAccessUser } from '@/api'
import { ClusterTarget } from '@/components/resource'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { InlineAlert } from '@/components/ui/state'
import { useAccessKubeconfig } from '@/hooks'
import { expiresAtText } from './grantColumns'
import { formatSpan, grantExpiry, grantKey, MIN_TOKEN_LIFETIME_MS, tokenSecretName } from './grants'
import { KubeconfigPanel } from './KubeconfigPanel'
import { useMinuteClock } from './useMinuteClock'

interface KubeconfigDialogProps {
    grant: BridgeAccessUser | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** Moves focus back to the control that opened the dialog, once it has closed. */
    returnFocus: () => void
}

/**
 * Issues a kubeconfig for an existing grant. Nothing is requested until the user presses the
 * button: for a grant with an expiry every request makes the cluster mint another token.
 */
export function KubeconfigDialog({ grant, open, onOpenChange, returnFocus }: KubeconfigDialogProps) {
    // The request is not cancellable once sent, so the dialog stays until its answer is on screen.
    const pending = useRef(false)
    return (
        <Dialog open={open} onOpenChange={(next) => (!next && pending.current ? undefined : onOpenChange(next))}>
            <DialogContent
                className="max-w-xl"
                onCloseAutoFocus={(event) => {
                    event.preventDefault()
                    returnFocus()
                }}
            >
                {/*
                  * Mounted with the dialog and keyed by grant: the kubeconfig lives in this
                  * component's state only, and is gone the moment the dialog closes.
                  */}
                {grant ? (
                    <KubeconfigFlow key={grantKey(grant)} grant={grant} pending={pending} onDone={() => onOpenChange(false)} />
                ) : null}
            </DialogContent>
        </Dialog>
    )
}

const mono = 'font-mono text-[0.8125rem] text-foreground'

function KubeconfigFlow({ grant, pending, onDone }: { grant: BridgeAccessUser; pending: MutableRefObject<boolean>; onDone: () => void }) {
    const issue = useAccessKubeconfig()
    const [issued, setIssued] = useState<{ kubeconfig: string; expiresAt?: string } | null>(null)
    const expiry = grantExpiry(grant, useMinuteClock())

    useEffect(() => {
        pending.current = issue.isPending
        return () => {
            pending.current = false
        }
    }, [issue.isPending, pending])

    const request = () => {
        issue.mutate(
            { namespace: grant.namespace, name: grant.name },
            {
                onSuccess: (response) => {
                    setIssued({ kubeconfig: response.kubeconfig, expiresAt: response.expiresAt })
                    // Component state is now the only place that holds the token.
                    issue.reset()
                },
            },
        )
    }

    if (issued !== null) {
        return (
            <div className="grid min-w-0 gap-4">
                <DialogHeader>
                    <DialogTitle>Kubeconfig for {grant.name}</DialogTitle>
                    <DialogDescription>
                        Works in namespace <span className={mono}>{grant.namespace}</span>{' '}
                        {/* The token's own expiry: a permanent grant whose stored token is missing gets a short-lived one. */}
                        {issued.expiresAt
                            ? `until ${expiresAtText(issued)}, or until the grant is revoked.`
                            : 'until the grant is revoked.'}
                    </DialogDescription>
                </DialogHeader>
                <KubeconfigPanel kubeconfig={issued.kubeconfig} grantName={grant.name} />
                <p className="text-xs text-muted-foreground">
                    Anyone who has this kubeconfig has this access. Bridge forgets it when you close this dialog.
                </p>
                <DialogFooter>
                    <Button onClick={onDone}>Done</Button>
                </DialogFooter>
            </div>
        )
    }

    let explanation: ReactNode
    let blocked = false
    switch (expiry.state) {
        case 'permanent':
            explanation = (
                <>
                    This grant has no expiry. Bridge returns the long-lived token stored in
                    secret <span className={mono}>{tokenSecretName(grant)}</span>: the same token every time, valid
                    until the grant is revoked. If that secret is missing, Kubernetes issues a token that lasts one hour instead.
                </>
            )
            break
        case 'unreadable':
            explanation = <>The expiry of this grant cannot be read, so Kubernetes issues a token that lasts one hour.</>
            break
        case 'expired':
            blocked = true
            explanation = <>This grant expired {formatSpan(expiry.remaining)} ago. No kubeconfig can be issued for it; revoke it and grant access again.</>
            break
        default:
            if (expiry.remaining < MIN_TOKEN_LIFETIME_MS) {
                blocked = true
                explanation = (
                    <>
                        This grant expires in {formatSpan(expiry.remaining)}. Kubernetes issues no token for less than 10 minutes,
                        so no new kubeconfig can be issued. Grant access again instead.
                    </>
                )
            } else {
                explanation = (
                    <>
                        Kubernetes issues a new token that works until the grant expires on {expiresAtText(grant)},{' '}
                        {formatSpan(expiry.remaining)} from now. Kubeconfigs issued earlier keep working until then; only
                        revoking the grant stops them.
                    </>
                )
            }
    }

    return (
        <div className="grid min-w-0 gap-4">
            <DialogHeader>
                <DialogTitle>Get a kubeconfig for {grant.name}</DialogTitle>
                <DialogDescription>{explanation}</DialogDescription>
            </DialogHeader>
            <ClusterTarget namespace={grant.namespace} />
            {issue.isError ? <InlineAlert>{issue.error.message}</InlineAlert> : null}
            <DialogFooter>
                <Button variant="outline" onClick={onDone} disabled={issue.isPending}>Cancel</Button>
                <Button onClick={request} disabled={blocked} loading={issue.isPending}>Issue kubeconfig</Button>
            </DialogFooter>
        </div>
    )
}
