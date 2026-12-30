import type { BridgeContextMapping, BridgeSession } from '@/api'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { InlineAlert } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import { useDeleteBridgeSession } from '@/hooks'
import { describeContext, formatCount } from '@/lib/format'

interface RemoveSessionDialogProps {
    open: boolean
    onOpenChange: (open: boolean) => void
    session: BridgeSession
    /** Mappings that take their role from this session. They stop working when it is removed. */
    mappings: BridgeContextMapping[]
}

/** How many mapped clusters are named before the rest is summed up. */
const NAMED = 5

export function RemoveSessionDialog({ open, onOpenChange, session, mappings }: RemoveSessionDialogProps) {
    const remove = useDeleteBridgeSession()

    const handleOpenChange = (next: boolean) => {
        if (!next) remove.reset()
        onOpenChange(next)
    }

    const confirm = () => {
        remove.mutate(session.name, {
            onSuccess: () => {
                toast.success('Session removed', { description: `Bridge no longer has the accounts and roles of ${session.name}.` })
                handleOpenChange(false)
            },
        })
    }

    return (
        <ConfirmDialog
            open={open}
            onOpenChange={handleOpenChange}
            title={`Remove the session ${session.name}?`}
            tone="danger"
            confirmLabel="Remove session"
            onConfirm={confirm}
            isPending={remove.isPending}
            description={
                <div className="grid gap-3">
                    <p>Bridge forgets this session and its list of accounts and roles.</p>
                    {mappings.length > 0 ? (
                        <div>
                            <p>
                                {formatCount(mappings.length, { one: 'cluster uses', other: 'clusters use' })} a role from it.
                                Bridge will fail to connect to {mappings.length === 1 ? 'it' : 'them'} from the next connection on, until you add the session again or remove the mapping:
                            </p>
                            <ul className="mt-1.5 list-disc pl-5 text-foreground">
                                {mappings.slice(0, NAMED).map((mapping) => (
                                    <li key={mapping.contextName} className="[overflow-wrap:anywhere]" title={mapping.contextName}>
                                        {describeContext(mapping.contextName, mapping.clusterName).title}
                                    </li>
                                ))}
                                {mappings.length > NAMED ? <li>and {mappings.length - NAMED} more</li> : null}
                            </ul>
                        </div>
                    ) : null}
                    <p>
                        Role mappings are kept. The AWS sign-in stored for this start URL is deleted with the session, unless another session uses the same start URL, so adding it again needs a new sign-in.
                    </p>
                </div>
            }
        >
            {remove.isError ? <InlineAlert>{remove.error.message}</InlineAlert> : null}
        </ConfirmDialog>
    )
}
