import { Globe, Menu, Search } from 'lucide-react'
import { useLocation } from 'react-router-dom'
import { ProtectionControl } from '@/components/protection/ProtectionControl'
import { Button } from '@/components/ui/button'
import { Kbd, MOD_KEY } from '@/components/ui/kbd'
import { StatusBadge } from '@/components/ui/status-badge'
import { Tooltip } from '@/components/ui/tooltip'
import { useActiveContextInfo, useCluster } from '@/context/ClusterContext'
import { deriveConnectionState, useDashboardStats, type ConnectionState } from '@/hooks'
import { describeContext } from '@/lib/format'
import type { StatusTone } from '@/lib/status'
import { matchRoute } from '@/routes'
import { useUIStore } from '@/store'
import { NamespacePicker } from './NamespacePicker'

const connectionLabels: Record<ConnectionState, { tone: StatusTone; label: string }> = {
    checking: { tone: 'neutral', label: 'Connecting' },
    connected: { tone: 'success', label: 'Connected' },
    degraded: { tone: 'warning', label: 'Degraded' },
    disconnected: { tone: 'danger', label: 'Disconnected' },
}

function ConnectionStatus() {
    const { context, cluster, server, isLoading, error } = useCluster()
    const stats = useDashboardStats()

    if (!isLoading && !error && !context) return null

    const state: ConnectionState = error
        ? 'disconnected'
        : isLoading
            ? 'checking'
            : deriveConnectionState(stats.isPending, stats.isError, stats.data)
    const { tone, label } = connectionLabels[state]

    const detail = error
        ? error.message
        : state === 'disconnected'
            ? stats.error?.message ?? 'The cluster did not answer.'
            : [cluster || context, server].filter(Boolean).join(' · ')

    return (
        // Fixed minimum width: the label changes length, the controls beside it must not move.
        // On a phone the namespace needs that space more.
        <div className="flex shrink-0 justify-end sm:min-w-[7.5rem]">
            <Tooltip content={detail} side="bottom" align="end">
                <StatusBadge tone={tone} label={label} loading={state === 'checking'} />
            </Tooltip>
        </div>
    )
}

export function TopBar() {
    const { pathname } = useLocation()
    const { context } = useCluster()
    const setMobileNavOpen = useUIStore((state) => state.setMobileNavOpen)
    const setCommandPaletteOpen = useUIStore((state) => state.setCommandPaletteOpen)
    const scope = matchRoute(pathname)?.scope

    return (
        <header className="flex h-topbar shrink-0 items-center gap-2 border-b bg-background px-3 sm:px-5 lg:px-6">
            <Button
                variant="ghost"
                size="icon"
                className="-ml-1 md:hidden"
                onClick={() => setMobileNavOpen(true)}
                aria-label="Open navigation"
            >
                <Menu className="h-5 w-5" aria-hidden="true" />
            </Button>

            <div className="flex min-w-0 flex-1 items-center">
                {context && scope === 'namespaced' ? <NamespacePicker /> : null}
                {context && scope === 'cluster' ? (
                    <span className="hidden items-center gap-2 text-sm text-muted-foreground sm:inline-flex">
                        <Globe className="h-4 w-4" aria-hidden="true" />
                        Cluster-wide
                    </span>
                ) : null}
            </div>

            <Button
                variant="outline"
                size="sm"
                className="h-9 gap-2 px-2.5 text-muted-foreground sm:px-3"
                onClick={() => setCommandPaletteOpen(true)}
                aria-label="Search pages, namespaces and clusters"
                aria-keyshortcuts="Meta+K Control+K"
            >
                <Search className="h-4 w-4" aria-hidden="true" />
                <span className="hidden lg:inline">Search</span>
                <span className="hidden items-center gap-0.5 lg:inline-flex" aria-hidden="true">
                    <Kbd>{MOD_KEY}</Kbd>
                    <Kbd>K</Kbd>
                </span>
            </Button>

            <ProtectionControl className="hidden rounded-full border bg-surface pl-3 pr-1 lg:flex" />

            <ConnectionStatus />
        </header>
    )
}

/** Below the top bar where that has no room for it: which protected cluster this is, and whether it is unlocked. */
export function ProtectionStrip() {
    const active = useActiveContextInfo()
    if (!active?.protected) return null
    return (
        <div className="flex shrink-0 items-center gap-2 border-b bg-surface py-1 pl-4 pr-2 sm:pl-5 lg:hidden">
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground" title={active.name}>
                {describeContext(active.name, active.cluster).title}
            </span>
            <ProtectionControl />
        </div>
    )
}
