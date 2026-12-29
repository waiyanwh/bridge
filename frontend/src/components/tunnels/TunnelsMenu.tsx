import { useState } from 'react'
import { Cable, ExternalLink, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/ui/state'
import { toast } from '@/components/ui/toast'
import { Tooltip } from '@/components/ui/tooltip'
import { useActiveContext } from '@/context/ClusterContext'
import { useDeleteTunnel, useIsDesktop, useTunnels } from '@/hooks'
import { formatCount } from '@/lib/format'
import { openExternal } from '@/lib/shell'
import { cn } from '@/lib/utils'
import type { TunnelInfo } from '@/api'

interface TunnelsMenuProps {
    /** False in the collapsed sidebar, where only the icon fits. */
    expanded?: boolean
}

const FORWARD_NOUN = { one: 'port forward', other: 'port forwards' }

/** Sidebar entry that lists the port forwards this Bridge process is running. */
export function TunnelsMenu({ expanded = true }: TunnelsMenuProps) {
    const [open, setOpen] = useState(false)
    // In the navigation drawer there may be no room beside the entry, so the list opens above it.
    const isDesktop = useIsDesktop()
    const tunnelsQuery = useTunnels()
    const tunnels = tunnelsQuery.data?.tunnels ?? []
    const activeCount = tunnels.filter((tunnel) => tunnel.status === 'Active').length
    const label = activeCount > 0 ? `Port forwards, ${activeCount} active` : 'Port forwards'

    const trigger = (
        <PopoverTrigger asChild>
            <button
                type="button"
                aria-label={label}
                className={cn(
                    'relative flex h-9 items-center gap-2.5 rounded-md text-sm text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-surface',
                    expanded ? 'w-full px-2.5' : 'w-9 justify-center',
                    open && 'bg-muted text-foreground'
                )}
            >
                <Cable className="h-4 w-4 shrink-0" aria-hidden="true" />
                {expanded ? <span className="flex-1 truncate text-left">Port forwards</span> : null}
                {activeCount > 0 ? (
                    <span
                        aria-hidden="true"
                        className={cn(
                            'flex h-5 min-w-5 items-center justify-center rounded-full bg-status-success/15 px-1 text-[0.6875rem] font-medium tabular-nums text-status-success',
                            !expanded && 'absolute -right-1 -top-1 h-4 min-w-4 bg-status-success text-background'
                        )}
                    >
                        {activeCount}
                    </span>
                ) : null}
            </button>
        </PopoverTrigger>
    )

    return (
        <Popover open={open} onOpenChange={setOpen}>
            {expanded ? trigger : <Tooltip content={open ? null : 'Port forwards'} side="right" asChild>{trigger}</Tooltip>}
            <PopoverContent
                side={isDesktop ? 'right' : 'top'}
                align={isDesktop ? 'end' : 'start'}
                sideOffset={10}
                className="w-[min(24rem,calc(100vw-2rem))] p-0"
                // The first control stops a port forward: a second Enter must not press it.
                onOpenAutoFocus={(event) => {
                    event.preventDefault()
                    if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus()
                }}
            >
                <div className="flex items-center justify-between gap-2 border-b px-3 py-2.5">
                    <h2 className="text-sm font-medium">Port forwards</h2>
                    {tunnels.length > 0 ? (
                        <span className="text-xs text-muted-foreground">{formatCount(tunnels.length, FORWARD_NOUN)}</span>
                    ) : null}
                </div>
                <div className="max-h-[min(24rem,60dvh)] overflow-y-auto overscroll-contain p-1.5">
                    {tunnelsQuery.isPending ? (
                        <div className="space-y-1.5 p-1.5">
                            <Skeleton className="h-16 w-full" />
                            <Skeleton className="h-16 w-full" />
                        </div>
                    ) : tunnelsQuery.isError && tunnels.length === 0 ? (
                        <ErrorState
                            size="sm"
                            title="Couldn't load port forwards"
                            message={tunnelsQuery.error.message}
                            onRetry={() => { void tunnelsQuery.refetch() }}
                            isRetrying={tunnelsQuery.isFetching}
                        />
                    ) : tunnels.length === 0 ? (
                        <EmptyState
                            size="sm"
                            icon={Cable}
                            title="No port forwards"
                            description="Open a service and choose Forward a port to reach it on localhost."
                        />
                    ) : (
                        <ul className="space-y-1">
                            {tunnels.map((tunnel) => <TunnelRow key={tunnel.id} tunnel={tunnel} />)}
                        </ul>
                    )}
                </div>
            </PopoverContent>
        </Popover>
    )
}

function TunnelRow({ tunnel }: { tunnel: TunnelInfo }) {
    const activeContext = useActiveContext()
    const deleteTunnel = useDeleteTunnel()
    const isActive = tunnel.status === 'Active'
    const otherCluster = tunnel.context && tunnel.context !== activeContext ? tunnel.context : undefined

    const stop = () => {
        deleteTunnel.mutate(tunnel.id, {
            onError: (error) => toast.error("Couldn't stop the port forward", { description: error.message }),
        })
    }

    return (
        <li className="rounded-md border bg-surface p-2.5">
            <div className="flex items-start gap-2">
                <span
                    className={cn('mt-1.5 h-2 w-2 shrink-0 rounded-full', isActive ? 'bg-status-success' : 'bg-status-danger')}
                    aria-hidden="true"
                />
                <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-[0.8125rem] font-medium" title={tunnel.resourceName}>
                        {tunnel.resourceName}
                    </p>
                    <p className="truncate text-xs text-muted-foreground" title={`${tunnel.resourceType} in ${tunnel.namespace}`}>
                        <span className="capitalize">{tunnel.resourceType}</span> in {tunnel.namespace}
                        {isActive ? null : ' · stopped'}
                    </p>
                    {otherCluster ? (
                        <p className="truncate text-xs text-status-warning" title={otherCluster}>
                            On another cluster: {otherCluster}
                        </p>
                    ) : null}
                </div>
                <Button
                    variant="ghost"
                    size="icon-sm"
                    className="-mr-1 -mt-1 text-muted-foreground"
                    onClick={stop}
                    loading={deleteTunnel.isPending}
                    aria-label={`${isActive ? 'Stop' : 'Remove'} port forward to ${tunnel.resourceName}`}
                >
                    <X className="h-4 w-4" aria-hidden="true" />
                </Button>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2 pl-4">
                <code className="rounded bg-muted px-1.5 py-0.5 text-xs tabular-nums">
                    localhost:{tunnel.localPort} → {tunnel.targetPort}
                </code>
                {isActive ? (
                    <Button
                        variant="link"
                        size="sm"
                        className="h-auto gap-1 p-0 text-xs"
                        onClick={() => {
                            openExternal(tunnel.url).catch((error: Error) => {
                                toast.error("Couldn't open the link", { description: error.message })
                            })
                        }}
                    >
                        Open
                        <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    </Button>
                ) : null}
            </div>
            {tunnel.errorMsg ? (
                <p className="mt-1.5 pl-4 text-xs text-status-danger [overflow-wrap:anywhere]">{tunnel.errorMsg}</p>
            ) : null}
        </li>
    )
}
