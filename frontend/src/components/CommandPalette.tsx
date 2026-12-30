import { Fragment, useEffect, useState } from 'react'
import { Check, FolderTree, Lock, Server, type LucideIcon } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import {
    CommandDialog,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList,
    CommandSeparator,
    CommandShortcut,
} from '@/components/ui/command'
import { Kbd } from '@/components/ui/kbd'
import { toast } from '@/components/ui/toast'
import { rankGroups, type PaletteEntry } from '@/components/layout/paletteSearch'
import { useCluster } from '@/context/ClusterContext'
import { ALL_NAMESPACES, useActiveNamespace, useNamespaces, useSwitchContext } from '@/hooks'
import { describeContext } from '@/lib/format'
import { cn } from '@/lib/utils'
import { appRoutes, matchRoute } from '@/routes'

interface CommandPaletteProps {
    open: boolean
    onOpenChange: (open: boolean) => void
}

interface Entry extends PaletteEntry {
    key: string
    /** Unique text cmdk identifies and matches the row by. */
    value: string
    icon: LucideIcon
    /** Second line under the label. */
    detail?: string
    mono?: boolean
    /** Full name, shown on hover because the label can be cut off. */
    title?: string
    isSelected?: boolean
    note?: string
    onSelect: () => void
}

interface EntryGroup {
    heading: string
    entries: Entry[]
}

/** Jump to any page, namespace or cluster from the keyboard. Opens with ⌘K, Ctrl+K or `/`. */
export function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
    useEffect(() => {
        const handleShortcut = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement | null
            const isTyping = Boolean(target?.closest('input, textarea, select, [contenteditable="true"], .monaco-editor, .xterm'))
            const commandShortcut = event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey) && !event.altKey
            const searchShortcut = event.key === '/' && !isTyping && !event.metaKey && !event.ctrlKey && !event.altKey
            // Ctrl+K clears to end of line in a shell; leave it alone inside the terminal.
            if (commandShortcut && target?.closest('.xterm')) return

            if (commandShortcut || searchShortcut) {
                event.preventDefault()
                onOpenChange(!open)
            }
        }

        document.addEventListener('keydown', handleShortcut)
        return () => document.removeEventListener('keydown', handleShortcut)
    }, [onOpenChange, open])

    return (
        <CommandDialog open={open} onOpenChange={onOpenChange}>
            {/* Mounted only while open, so the search starts empty each time and nothing is fetched for a closed palette. */}
            <PaletteContent onClose={() => onOpenChange(false)} />
        </CommandDialog>
    )
}

function PaletteContent({ onClose }: { onClose: () => void }) {
    const [search, setSearch] = useState('')
    const navigate = useNavigate()
    const { pathname } = useLocation()
    const { context, contexts } = useCluster()
    const { namespace, setNamespace } = useActiveNamespace()
    const namespacesQuery = useNamespaces()
    const switchContext = useSwitchContext()

    const selectRoute = (path: string) => {
        onClose()
        navigate(path)
    }

    const selectNamespace = (next: string) => {
        setNamespace(next)
        onClose()
        // A namespace only matters on pages that list namespaced resources; go to one if we are elsewhere.
        if (matchRoute(pathname)?.scope !== 'namespaced') navigate('/pods')
    }

    const selectContext = (name: string) => {
        onClose()
        switchContext.mutate(name, {
            onError: (error) => toast.error("Couldn't switch cluster", { description: error.message }),
        })
    }

    const groups: EntryGroup[] = []
    for (const route of appRoutes) {
        let group = groups.find((candidate) => candidate.heading === route.category)
        if (!group) groups.push(group = { heading: route.category, entries: [] })
        group.entries.push({
            key: route.path,
            value: `${route.label} ${route.description} ${route.keywords.join(' ')}`,
            label: route.label,
            text: `${route.description} ${route.keywords.join(' ')}`,
            icon: route.icon,
            detail: route.description,
            note: pathname === route.path ? 'Current page' : undefined,
            onSelect: () => selectRoute(route.path),
        })
    }
    if (context) {
        groups.push({
            heading: 'Switch namespace',
            entries: [
                {
                    key: 'all',
                    value: 'namespace all namespaces',
                    label: 'All namespaces',
                    icon: FolderTree,
                    isSelected: namespace === ALL_NAMESPACES,
                    onSelect: () => selectNamespace(ALL_NAMESPACES),
                },
                ...(namespacesQuery.data?.namespaces ?? []).map((name): Entry => ({
                    key: name,
                    value: `namespace ${name}`,
                    label: name,
                    text: 'namespace',
                    icon: FolderTree,
                    mono: true,
                    title: name,
                    isSelected: namespace === name,
                    onSelect: () => selectNamespace(name),
                })),
            ],
        })
    }
    const otherContexts = contexts.filter((entry) => entry.name !== context)
    if (otherContexts.length > 0) {
        groups.push({
            heading: 'Switch cluster',
            entries: otherContexts.map((entry) => {
                const { title, detail } = describeContext(entry.name, entry.cluster)
                return {
                    key: entry.name,
                    value: `cluster context ${entry.name} ${entry.cluster}`,
                    label: title,
                    text: `cluster context ${entry.name} ${entry.cluster}`,
                    icon: entry.protected ? Lock : Server,
                    detail,
                    note: entry.protected ? 'Protected' : undefined,
                    title: entry.name,
                    onSelect: () => selectContext(entry.name),
                }
            }),
        })
    }

    return (
        <>
            <CommandInput
                value={search}
                onValueChange={setSearch}
                placeholder="Search pages, namespaces and clusters…"
                aria-label="Search pages, namespaces and clusters"
                spellCheck={false}
            />
            <CommandList className="max-h-[min(60dvh,30rem)]">
                <CommandEmpty>Nothing matches “{search.trim()}”.</CommandEmpty>
                {rankGroups(groups, search).map(({ heading, entries }, index) => (
                    <Fragment key={heading}>
                        {index > 0 ? <CommandSeparator /> : null}
                        <CommandGroup heading={heading}>
                            {entries.map((entry) => (
                                <CommandItem key={entry.key} value={entry.value} onSelect={entry.onSelect} className="gap-3" title={entry.title}>
                                    <entry.icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                                    <span className="min-w-0 flex-1">
                                        <span className={cn('block truncate', entry.mono ? 'font-mono text-[0.8125rem]' : 'font-medium')}>{entry.label}</span>
                                        {entry.detail ? <span className="block truncate text-xs text-muted-foreground">{entry.detail}</span> : null}
                                    </span>
                                    {entry.note ? <CommandShortcut className="shrink-0 tracking-normal">{entry.note}</CommandShortcut> : null}
                                    {entry.isSelected ? <Check className="h-4 w-4 shrink-0 text-primary" aria-label="Selected" /> : null}
                                </CommandItem>
                            ))}
                        </CommandGroup>
                    </Fragment>
                ))}
            </CommandList>
            <div className="hidden items-center gap-4 border-t px-3 py-2 text-xs text-muted-foreground sm:flex" aria-hidden="true">
                <span className="inline-flex items-center gap-1.5"><Kbd>↑</Kbd><Kbd>↓</Kbd> Move</span>
                <span className="inline-flex items-center gap-1.5"><Kbd>↵</Kbd> Open</span>
                <span className="ml-auto inline-flex items-center gap-1.5"><Kbd>Esc</Kbd> Close</span>
            </div>
        </>
    )
}
