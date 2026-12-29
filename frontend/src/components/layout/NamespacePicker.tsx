import { useMemo, useState } from 'react'
import { Check, ChevronsUpDown } from 'lucide-react'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useSettings } from '@/context/SettingsContext'
import { ALL_NAMESPACES, useActiveNamespace, useNamespaces } from '@/hooks'
import { cn } from '@/lib/utils'

const SYSTEM_NAMESPACES = new Set(['kube-system', 'kube-public', 'kube-node-lease'])
// A Kubernetes namespace is a DNS label: lowercase letters, digits and dashes, at most 63 characters.
const NAMESPACE_PATTERN = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/

/** Searchable namespace selection for pages that list namespaced resources. */
export function NamespacePicker({ className }: { className?: string }) {
    const [open, setOpen] = useState(false)
    const [search, setSearch] = useState('')
    const { namespace, isAll, setNamespace } = useActiveNamespace()
    const namespacesQuery = useNamespaces()
    const { showSystemNamespaces } = useSettings()

    const namespaces = useMemo(() => {
        const all = namespacesQuery.data?.namespaces ?? []
        return all.filter((name) => showSystemNamespaces || !SYSTEM_NAMESPACES.has(name) || name === namespace)
    }, [namespacesQuery.data, showSystemNamespaces, namespace])

    // People whose access is limited to a few namespaces cannot list them, so let them type one.
    const cannotList = namespacesQuery.isError || (namespacesQuery.isSuccess && namespaces.length === 0)
    const typed = search.trim().toLowerCase()
    const canUseTyped = cannotList && NAMESPACE_PATTERN.test(typed)

    const choose = (next: string) => {
        setNamespace(next)
        setOpen(false)
    }

    const handleOpenChange = (next: boolean) => {
        setOpen(next)
        if (!next) setSearch('')
    }

    return (
        <Popover open={open} onOpenChange={handleOpenChange}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    role="combobox"
                    aria-expanded={open}
                    aria-label={`Namespace: ${isAll ? 'all namespaces' : namespace}`}
                    title={isAll ? undefined : namespace}
                    className={cn(
                        'motion-press flex h-9 min-w-0 max-w-[18rem] items-center gap-2 rounded-md border border-input bg-background px-2.5 text-sm hover:bg-accent sm:px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                        className
                    )}
                >
                    <span className="hidden shrink-0 text-muted-foreground sm:inline">Namespace</span>
                    <span className={cn('min-w-0 truncate font-medium', !isAll && 'font-mono text-[0.8125rem]')}>
                        {isAll ? 'All namespaces' : namespace}
                    </span>
                    <ChevronsUpDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                </button>
            </PopoverTrigger>
            <PopoverContent className="w-[min(20rem,calc(100vw-2rem))] p-0">
                <Command loop>
                    <CommandInput
                        value={search}
                        onValueChange={setSearch}
                        placeholder={cannotList ? 'Type a namespace name…' : 'Search namespaces…'}
                        aria-label="Search namespaces"
                        spellCheck={false}
                    />
                    <CommandList className="max-h-[min(20rem,50dvh)]">
                        {!cannotList ? <CommandEmpty>No namespace matches.</CommandEmpty> : null}
                        <CommandGroup>
                            <CommandItem value="all namespaces" onSelect={() => choose(ALL_NAMESPACES)} className="gap-2">
                                <Check className={cn('h-4 w-4 shrink-0', isAll ? 'text-primary' : 'invisible')} aria-hidden="true" />
                                All namespaces
                            </CommandItem>
                            {namespaces.map((name) => (
                                <CommandItem key={name} value={name} onSelect={() => choose(name)} className="gap-2" title={name}>
                                    <Check
                                        className={cn('h-4 w-4 shrink-0', name === namespace ? 'text-primary' : 'invisible')}
                                        aria-hidden="true"
                                    />
                                    <span className="truncate font-mono text-[0.8125rem]">{name}</span>
                                </CommandItem>
                            ))}
                            {canUseTyped && !namespaces.includes(typed) ? (
                                <CommandItem value={typed} onSelect={() => choose(typed)} className="gap-2">
                                    <span className="h-4 w-4 shrink-0" aria-hidden="true" />
                                    <span className="truncate">
                                        Use <span className="font-mono text-[0.8125rem]">{typed}</span>
                                    </span>
                                </CommandItem>
                            ) : null}
                        </CommandGroup>
                    </CommandList>
                    {cannotList ? (
                        <p className="border-t px-3 py-2 text-xs text-muted-foreground">
                            {namespacesQuery.isError
                                ? "Bridge couldn't list namespaces, which is normal when your access is limited to specific ones. Type the name of a namespace you can use."
                                : 'This cluster returned no namespaces. Type the name of a namespace you can use.'}
                        </p>
                    ) : null}
                </Command>
            </PopoverContent>
        </Popover>
    )
}
