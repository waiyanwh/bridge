import { useState } from 'react'
import { AlertTriangle, Check, ChevronsUpDown, Loader2, Lock, Server, Unlock } from 'lucide-react'
import { ProtectionMark } from '@/components/protection/ProtectionMark'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip } from '@/components/ui/tooltip'
import { useActiveContextInfo, useCluster } from '@/context/ClusterContext'
import { useProtectionGate } from '@/context/ProtectionContext'
import { useSwitchContext } from '@/hooks'
import { describeContext } from '@/lib/format'
import { cn } from '@/lib/utils'

interface ContextSwitcherProps {
    /** False in the collapsed sidebar, where only the icon fits. */
    expanded?: boolean
    className?: string
}

const triggerBase =
    'motion-press flex items-center rounded-md text-left text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-surface'

/** Shows which cluster Bridge is connected to and switches between the contexts in the kubeconfig. */
export function ContextSwitcher({ expanded = true, className }: ContextSwitcherProps) {
    const [open, setOpen] = useState(false)
    const { context, contexts, cluster, isLoading, error, refetch } = useCluster()
    const active = useActiveContextInfo()
    const { locked } = useProtectionGate()
    const switchContext = useSwitchContext()
    const switchingTo = switchContext.isPending ? switchContext.variables : undefined

    const handleOpenChange = (next: boolean) => {
        // Stay open while a switch is running, so its outcome is always seen.
        if (!next && switchContext.isPending) return
        if (!next) switchContext.reset()
        setOpen(next)
    }

    const handleSelect = (name: string) => {
        if (name === context) {
            handleOpenChange(false)
            return
        }
        switchContext.mutate(name, {
            onSuccess: () => {
                switchContext.reset()
                setOpen(false)
            },
        })
    }

    if (isLoading) {
        return expanded
            ? <Skeleton className={cn('h-11 w-full', className)} />
            : <Skeleton className={cn('h-9 w-9', className)} />
    }

    if (error) {
        const retry = (
            <button
                type="button"
                onClick={refetch}
                aria-label="Bridge isn't responding. Retry"
                className={cn(triggerBase, 'text-status-danger', expanded ? 'h-11 w-full gap-2.5 px-2.5' : 'h-9 w-9 justify-center', className)}
            >
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                {expanded ? (
                    <span className="min-w-0">
                        <span className="block truncate font-medium">Bridge isn't responding</span>
                        <span className="block truncate text-xs text-muted-foreground">Retry</span>
                    </span>
                ) : null}
            </button>
        )
        return expanded ? retry : <Tooltip content="Bridge isn't responding. Retry" side="right" asChild>{retry}</Tooltip>
    }

    const label = context ? describeContext(context, cluster) : { title: 'No cluster selected', detail: '' }
    const title = label.title
    const protection = !active?.protected ? '' : locked ? 'Protected' : 'Unlocked'
    const ProtectionIcon = locked ? Lock : Unlock
    const trigger = (
        <PopoverTrigger asChild>
            <button
                type="button"
                role="combobox"
                aria-expanded={open}
                aria-label={context ? `Cluster: ${title}. ${protection ? `${protection}. ` : ''}Switch cluster` : 'Choose a cluster'}
                title={context || undefined}
                className={cn(triggerBase, expanded ? 'h-11 w-full gap-2.5 px-2.5' : 'relative h-9 w-9 justify-center', className)}
            >
                <Server className={cn('h-4 w-4 shrink-0', context ? 'text-primary' : 'text-muted-foreground')} aria-hidden="true" />
                {protection && !expanded ? (
                    // The word is in the tooltip and in the top bar.
                    <span className="absolute bottom-0.5 right-0.5 rounded-full bg-surface p-0.5" aria-hidden="true">
                        <ProtectionIcon className={cn('h-2.5 w-2.5', locked ? 'text-status-info' : 'text-status-warning')} />
                    </span>
                ) : null}
                {expanded ? (
                    <>
                        <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium leading-5">{title}</span>
                            {label.detail || protection ? (
                                <span className="flex items-center gap-1.5 text-[0.6875rem] leading-4 text-muted-foreground">
                                    <ProtectionMark info={active} />
                                    <span className="truncate">{label.detail}</span>
                                </span>
                            ) : null}
                        </span>
                        <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    </>
                ) : null}
            </button>
        </PopoverTrigger>
    )

    return (
        <Popover open={open} onOpenChange={handleOpenChange}>
            {expanded ? trigger : (
                <Tooltip content={open ? null : [title, protection].filter(Boolean).join(' · ')} side="right" asChild>{trigger}</Tooltip>
            )}
            <PopoverContent
                side={expanded ? 'bottom' : 'right'}
                align="start"
                className="w-[min(24rem,calc(100vw-2rem))] p-0"
            >
                <Command loop>
                    <CommandInput placeholder="Search clusters…" aria-label="Search clusters" spellCheck={false} />
                    <CommandList className="max-h-[min(22rem,50dvh)]">
                        <CommandEmpty>
                            {contexts.length === 0 ? 'Your kubeconfig has no contexts.' : 'No cluster matches.'}
                        </CommandEmpty>
                        <CommandGroup heading="Kubeconfig contexts">
                            {contexts.map((entry) => {
                                const isCurrent = entry.name === context
                                const isSwitching = entry.name === switchingTo
                                const entryLabel = describeContext(entry.name, entry.cluster)
                                return (
                                    <CommandItem
                                        key={entry.name}
                                        value={`${entry.name} ${entry.cluster}`}
                                        disabled={Boolean(switchingTo)}
                                        onSelect={() => handleSelect(entry.name)}
                                        className="gap-2.5"
                                        title={entry.name}
                                    >
                                        <span className="flex h-4 w-4 shrink-0 items-center justify-center" aria-hidden="true">
                                            {isSwitching
                                                ? <Loader2 className="h-4 w-4 animate-spin" />
                                                : isCurrent ? <Check className="h-4 w-4 text-primary" /> : null}
                                        </span>
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate font-medium">{entryLabel.title}</span>
                                            {entryLabel.detail || entry.protected ? (
                                                <span className="flex items-center gap-1.5 text-[0.6875rem] text-muted-foreground">
                                                    <ProtectionMark info={entry} />
                                                    <span className="truncate">{entryLabel.detail}</span>
                                                </span>
                                            ) : null}
                                        </span>
                                        {isCurrent ? <span className="shrink-0 text-xs text-muted-foreground">Connected</span> : null}
                                    </CommandItem>
                                )
                            })}
                        </CommandGroup>
                    </CommandList>
                    {switchContext.isError ? (
                        <p role="alert" className="border-t px-3 py-2 text-sm text-status-danger [overflow-wrap:anywhere]">
                            {switchContext.error.message}
                        </p>
                    ) : null}
                </Command>
            </PopoverContent>
        </Popover>
    )
}
