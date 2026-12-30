import { useId, useState } from 'react'
import type { ContextInfo } from '@/api'
import { ContextTarget } from '@/components/aws/ContextTarget'
import { describeProtection } from '@/components/protection/model'
import { useMinutesLeft } from '@/components/protection/useMinutesLeft'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState, InlineAlert } from '@/components/ui/state'
import { Switch } from '@/components/ui/switch'
import { toast } from '@/components/ui/toast'
import { useContexts, useSetContextProtection } from '@/hooks'
import { describeContext } from '@/lib/format'

/** Every context of the kubeconfig, whether it is protected and why, and the switch to change that. */
export function ProtectedContexts() {
    const query = useContexts()
    const contexts = query.data?.contexts ?? []
    const problem = query.data?.protectionError
    return (
        <>
            <p className="px-4 py-3 text-sm leading-5 text-muted-foreground">
                In a protected cluster Bridge refuses every change until you unlock it for a limited time. Reading always
                works, and so do port forwards. Clusters with prod or prd in their name are protected unless you turn it off here.
            </p>
            {problem ? <InlineAlert tone="warning" className="rounded-none border-x-0 border-b-0">{problem}</InlineAlert> : null}
            {query.isPending ? (
                <div className="space-y-3 p-4" aria-busy="true" aria-label="Loading clusters">
                    <Skeleton className="h-9 w-full" />
                    <Skeleton className="h-9 w-full" />
                </div>
            ) : !query.data ? (
                <ErrorState
                    size="sm"
                    title="Couldn't load your clusters"
                    error={query.error}
                    onRetry={() => { void query.refetch() }}
                    isRetrying={query.isFetching}
                />
            ) : contexts.length === 0 ? (
                <p className="px-4 py-4 text-sm text-muted-foreground">Your kubeconfig has no contexts.</p>
            ) : (
                <ul className="divide-y">
                    {contexts.map((context) => <ContextRow key={context.name} context={context} disabled={Boolean(problem)} />)}
                </ul>
            )}
        </>
    )
}

function ContextRow({ context, disabled }: { context: ContextInfo; disabled: boolean }) {
    const id = useId()
    const [confirming, setConfirming] = useState(false)
    const change = useSetContextProtection()
    const minutes = useMinutesLeft(context.unlockedUntil)
    const { title, detail } = describeContext(context.name, context.cluster)

    const handleOpenChange = (next: boolean) => {
        if (!next) change.reset()
        setConfirming(next)
    }

    const handleSwitch = (next: boolean) => {
        // Not `disabled` while a change is saved: that would take the focus away.
        if (change.isPending) return
        if (!next) {
            setConfirming(true)
            return
        }
        change.mutate({ contextName: context.name, isProtected: true }, {
            onError: (error) => toast.error(`Couldn't protect ${title}`, { description: error.message }),
        })
    }

    const stopProtecting = () => {
        change.mutate({ contextName: context.name, isProtected: false }, { onSuccess: () => handleOpenChange(false) })
    }

    return (
        <li className="flex items-center justify-between gap-6 px-4 py-3">
            <div className="min-w-0">
                <label htmlFor={`${id}switch`} className="text-sm font-medium [overflow-wrap:anywhere]" title={context.name}>
                    <span className="sr-only">Protect </span>{title}
                </label>
                <p id={`${id}state`} className="mt-0.5 text-sm leading-5 text-muted-foreground">
                    {describeProtection(context.name, context, minutes)}
                </p>
                {detail ? <p className="text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">{detail}</p> : null}
            </div>
            <Switch
                id={`${id}switch`}
                aria-describedby={`${id}state`}
                checked={context.protected}
                onCheckedChange={handleSwitch}
                disabled={disabled}
            />
            <ConfirmDialog
                open={confirming}
                onOpenChange={handleOpenChange}
                title={`Stop protecting ${title}?`}
                description="Every action in Bridge then changes this cluster right away, without unlocking it first. It stays that way until you turn protection on again."
                confirmLabel="Stop protecting"
                tone="danger"
                onConfirm={stopProtecting}
                isPending={change.isPending}
            >
                <ContextTarget contextName={context.name} clusterName={context.cluster} />
                {change.isError ? <InlineAlert>{change.error.message}</InlineAlert> : null}
            </ConfirmDialog>
        </li>
    )
}
