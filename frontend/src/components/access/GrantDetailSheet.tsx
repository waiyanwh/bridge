import { useRef, useState } from 'react'
import { FileKey, ShieldOff, Users } from 'lucide-react'
import type { BridgeAccessUser } from '@/api'
import { GuardedButton } from '@/components/protection/GuardedButton'
import { ClusterTarget, QueryBoundary, ResourceSheet, SheetSections } from '@/components/resource'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { DetailItem, DetailList, DetailSection } from '@/components/ui/detail'
import { Skeleton } from '@/components/ui/skeleton'
import { InlineAlert } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import { useProtectionGate } from '@/context/ProtectionContext'
import { useRevokeAccess, useRoles } from '@/hooks'
import { formatDateTime } from '@/lib/format'
import { createdAtIso, expiresAtText, GrantStatus } from './grantColumns'
import { CLEANUP_INTERVAL_MINUTES, formatAge, formatSpan, grantExpiry, parseGrantTime, tokenSecretName, type GrantExpiry } from './grants'
import { KubeconfigDialog } from './KubeconfigDialog'
import { RuleList } from './RuleList'
import { useMinuteClock } from './useMinuteClock'

interface GrantDetailSheetProps {
    grant: BridgeAccessUser | null
    open: boolean
    onOpenChange: (open: boolean) => void
    /** The grant has left the list: revoked, or removed after it expired. */
    isGone?: boolean
    /** Reloads the list. Called when a revoke fails, because it may have removed part of the grant. */
    onRefresh: () => void
}

const mono = 'font-mono text-[0.8125rem]'

/** One team access grant: when it ends, what it allows, what it is made of, and the two things that can be done with it. */
export function GrantDetailSheet({ grant, open, onOpenChange, isGone = false, onRefresh }: GrantDetailSheetProps) {
    const now = useMinuteClock()
    const revoked = useRef(false)
    const { locked } = useProtectionGate()
    if (!grant) return null
    const expiry = grantExpiry(grant, now)
    const created = parseGrantTime(grant.createdAt)
    const permanent = expiry.state === 'permanent'

    return (
        <ResourceSheet
            open={open}
            onOpenChange={onOpenChange}
            kind="Access grant"
            icon={Users}
            name={grant.name}
            namespace={grant.namespace}
            status={<GrantStatus grant={grant} />}
            actions={
                <>
                    <KubeconfigAction grant={grant} disabled={isGone || expiry.state === 'expired'} />
                    <RevokeAction
                        grant={grant}
                        expiry={expiry}
                        disabled={isGone}
                        onRevoked={() => {
                            revoked.current = true
                            onOpenChange(false)
                        }}
                        onFailed={onRefresh}
                    />
                </>
            }
            onCloseAutoFocus={(event) => {
                if (!revoked.current) return
                revoked.current = false
                // The row this was opened from is about to leave the list and would take focus with it.
                event.preventDefault()
                document.getElementById('main')?.focus({ preventScroll: true })
            }}
            isGone={isGone}
        >
            <SheetSections>
                {expiry.state === 'expired' && !isGone ? (
                    <InlineAlert tone="warning">
                        This grant expired on {expiresAtText(grant)}, and no token issued for it was valid past that
                        time. {locked
                            ? 'Bridge does not remove it while this cluster is protected. Unlock the cluster to have it removed, or to revoke it yourself.'
                            : `Bridge removes expired grants every ${CLEANUP_INTERVAL_MINUTES} minutes while it runs and is connected to this cluster; revoke this one to remove it now.`}
                    </InlineAlert>
                ) : null}
                {expiry.state === 'unreadable' ? (
                    <InlineAlert tone="warning">
                        The expiry on this grant's service account is not a timestamp (<span className={mono}>{expiry.raw}</span>).
                        Bridge's cleanup leaves the grant alone, so it stays until you revoke it.
                    </InlineAlert>
                ) : null}

                <DetailSection title="Details">
                    <DetailList>
                        <DetailItem label="Expires">
                            {expiry.state === 'permanent'
                                ? 'Never. The access lasts until it is revoked.'
                                : expiry.state === 'unreadable'
                                    ? 'Unreadable'
                                    : `${expiresAtText(grant)} (${expiry.state === 'expired' ? `${formatSpan(expiry.remaining)} ago` : `${formatSpan(expiry.remaining)} from now`})`}
                        </DetailItem>
                        <DetailItem label="Created">
                            {created === null ? 'Unknown' : `${formatDateTime(createdAtIso(grant))} (${formatAge(now - created)} ago)`}
                        </DetailItem>
                        <DetailItem label="Works in">
                            Namespace <span className={mono}>{grant.namespace}</span> only
                        </DetailItem>
                        {grant.username && grant.username !== grant.name ? (
                            <DetailItem label="Label" mono>{grant.username}</DetailItem>
                        ) : null}
                    </DetailList>
                </DetailSection>

                <DetailSection title="Permissions">
                    {isGone ? (
                        <p className="text-sm text-muted-foreground">Not shown: the grant no longer exists.</p>
                    ) : (
                        <GrantPermissions key={`${grant.namespace}/${grant.name}`} grant={grant} enabled={open} />
                    )}
                </DetailSection>

                <DetailSection title="Kubernetes objects">
                    <DetailList>
                        <DetailItem label="Service account" mono>{grant.serviceAccount}</DetailItem>
                        <DetailItem label="Role" mono>{grant.role}</DetailItem>
                        <DetailItem label="Role binding" mono>{grant.roleBinding}</DetailItem>
                        {permanent ? <DetailItem label="Token secret" mono>{tokenSecretName(grant)}</DetailItem> : null}
                    </DetailList>
                    <p className="text-xs text-muted-foreground">
                        {permanent
                            ? 'The secret holds the long-lived token. Revoking deletes all four objects.'
                            : 'Tokens are issued on request and stored nowhere. Revoking deletes all three objects.'}
                    </p>
                </DetailSection>
            </SheetSections>
        </ResourceSheet>
    )
}

/** The rules of the grant's role as they are in the cluster now, which is what the kubeconfig can actually do. */
function GrantPermissions({ grant, enabled }: { grant: BridgeAccessUser; enabled: boolean }) {
    const query = useRoles(grant.namespace, { enabled })
    return (
        <QueryBoundary query={query} what="the grant's role">
            {(data) => {
                const role = data.roles.find((candidate) => candidate.name === grant.role && candidate.namespace === grant.namespace)
                if (!role && query.isFetching && !query.isFetchedAfterMount) {
                    // Roles cached before this grant was made; the current ones are on their way.
                    return <Skeleton className="h-24 w-full" aria-busy="true" aria-label="Loading the grant's role" />
                }
                if (!role) {
                    return (
                        <InlineAlert tone="warning">
                            Bridge found no role named <span className={mono}>{grant.role}</span> in
                            namespace <span className={mono}>{grant.namespace}</span>. Without it, this grant's kubeconfig can do nothing.
                        </InlineAlert>
                    )
                }
                return (
                    <div className="space-y-2">
                        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                            The kubeconfig acts as service account <span className={`${mono} text-foreground`}>{grant.serviceAccount}</span>,
                            which is bound to role <span className={`${mono} text-foreground`}>{grant.role}</span>. Every verb below
                            applies to every resource beside it.
                        </p>
                        <RuleList rules={role.rules} emptyLabel="The role has no rules, so this grant's kubeconfig can do nothing." />
                    </div>
                )
            }}
        </QueryBoundary>
    )
}

function KubeconfigAction({ grant, disabled }: { grant: BridgeAccessUser; disabled: boolean }) {
    const [open, setOpen] = useState(false)
    const button = useRef<HTMLButtonElement>(null)
    return (
        <>
            <Button ref={button} variant="outline" size="sm" onClick={() => setOpen(true)} disabled={disabled}>
                <FileKey className="h-3.5 w-3.5" aria-hidden="true" />
                Get kubeconfig
            </Button>
            <KubeconfigDialog grant={grant} open={open} onOpenChange={setOpen} returnFocus={() => button.current?.focus()} />
        </>
    )
}

interface RevokeActionProps {
    grant: BridgeAccessUser
    expiry: GrantExpiry
    disabled: boolean
    onRevoked: () => void
    onFailed: () => void
}

function RevokeAction({ grant, expiry, disabled, onRevoked, onFailed }: RevokeActionProps) {
    const [open, setOpen] = useState(false)
    const revoke = useRevokeAccess()

    const handleOpenChange = (next: boolean) => {
        if (!next) revoke.reset()
        setOpen(next)
    }

    const confirm = () => {
        revoke.mutate(
            { namespace: grant.namespace, name: grant.name },
            {
                onSuccess: () => {
                    toast.success('Access revoked', { description: `${grant.name} no longer has access to ${grant.namespace}.` })
                    handleOpenChange(false)
                    onRevoked()
                },
                // A revoke that fails halfway has still removed some of the grant's objects.
                onError: onFailed,
            },
        )
    }

    const objects = expiry.state === 'permanent'
        ? 'its service account, role, role binding and token secret'
        : 'its service account, role and role binding'

    return (
        <>
            <GuardedButton icon={ShieldOff} variant="outline" size="sm" onClick={() => setOpen(true)} disabled={disabled}>
                Revoke access
            </GuardedButton>
            <ConfirmDialog
                open={open}
                onOpenChange={handleOpenChange}
                title={`Revoke access for ${grant.name}?`}
                description={
                    <div className="space-y-2">
                        <p>
                            {expiry.state === 'expired' ? (
                                <>The access of <span className="font-mono text-foreground">{grant.name}</span> has already expired. Revoking removes what is left of the grant.</>
                            ) : (
                                <>
                                    <span className="font-mono text-foreground">{grant.name}</span> loses access to
                                    namespace <span className="font-mono text-foreground">{grant.namespace}</span> immediately:
                                    every kubeconfig issued for this grant stops working.
                                </>
                            )}
                        </p>
                        <p>Bridge deletes {objects}. This cannot be undone; to give the access back, grant it again.</p>
                    </div>
                }
                confirmLabel="Revoke access"
                tone="danger"
                onConfirm={confirm}
                isPending={revoke.isPending}
                changesCluster
            >
                <ClusterTarget namespace={grant.namespace} />
                {revoke.isError ? <InlineAlert>{revoke.error.message}</InlineAlert> : null}
            </ConfirmDialog>
        </>
    )
}
