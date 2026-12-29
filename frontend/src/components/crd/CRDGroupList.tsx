import { useDeferredValue, useId, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Puzzle, Search, SearchX, X } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import type { CRDGroup, CRDResource } from '@/api'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/ui/state'
import { formatCount } from '@/lib/format'
import { filterGroups, GROUP_NOUN, KIND_NOUN, kindPath, OPEN_GROUP_PARAM, type VisibleGroup } from './crdGroups'

function KindRow({ group, resource }: { group: string; resource: CRDResource }) {
    const scope = resource.namespaced ? 'Namespaced' : 'Cluster'
    return (
        <li>
            <Link
                to={kindPath(group, resource)}
                className="flex min-h-11 items-center gap-3 py-2 pl-10 pr-4 hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
                <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium [overflow-wrap:anywhere] sm:truncate" title={resource.kind}>{resource.kind}</span>
                    <span className="block font-mono text-xs text-muted-foreground [overflow-wrap:anywhere] sm:truncate" title={resource.name}>{resource.name}</span>
                    {/* A phone has no room for the columns on the right. */}
                    <span className="block text-xs text-muted-foreground sm:hidden">
                        <span className="font-mono">{resource.version}</span> · {scope}
                    </span>
                </span>
                <Badge variant={resource.namespaced ? 'secondary' : 'outline'} className="hidden shrink-0 sm:inline-flex">
                    {scope}
                </Badge>
                <span className="hidden w-20 shrink-0 truncate text-right font-mono text-xs text-muted-foreground sm:block" title={resource.version}>
                    {resource.version}
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            </Link>
        </li>
    )
}

interface GroupSectionProps {
    group: VisibleGroup
    open: boolean
    /** Leave out while a search decides what is open. */
    onToggle?: () => void
}

function GroupSection({ group, open, onToggle }: GroupSectionProps) {
    const listId = useId()
    const label = (
        <>
            <span className="min-w-0 truncate font-mono text-[0.8125rem] font-medium" title={group.name}>{group.name}</span>
            <span className="ml-auto shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
                {formatCount(group.resources.length, KIND_NOUN)}
            </span>
        </>
    )
    return (
        <li>
            <h2>
                {onToggle ? (
                    <button
                        type="button"
                        aria-expanded={open}
                        aria-controls={open ? listId : undefined}
                        onClick={onToggle}
                        className="flex h-11 w-full items-center gap-2 px-4 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    >
                        {open
                            ? <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            : <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                        {label}
                    </button>
                ) : (
                    <span className="flex h-11 w-full items-center gap-2 pl-10 pr-4">{label}</span>
                )}
            </h2>
            {open ? (
                <ul id={listId} className="divide-y border-t bg-muted/20">
                    {group.resources.map((resource) => <KindRow key={resource.name} group={group.name} resource={resource} />)}
                </ul>
            ) : null}
        </li>
    )
}

/** The kinds that extensions add to the cluster, folded by API group, with a search across all of them. */
export function CRDGroupList({ groups }: { groups: CRDGroup[] }) {
    const [search, setSearch] = useState('')
    const deferredSearch = useDeferredValue(search)
    // Kept in the URL, so coming back from a kind finds the groups as they were left.
    const [params, setParams] = useSearchParams()
    const expanded = useMemo(() => new Set(params.getAll(OPEN_GROUP_PARAM)), [params])

    const term = deferredSearch.trim().toLowerCase()
    const visible = useMemo(() => filterGroups(groups, term), [groups, term])
    const isSearching = search.trim().length > 0
    const kindCount = visible.reduce((sum, group) => sum + group.resources.length, 0)

    const toggle = (name: string) => {
        setParams((current) => {
            const open = new Set(current.getAll(OPEN_GROUP_PARAM))
            if (!open.delete(name)) open.add(name)
            const next = new URLSearchParams(current)
            next.delete(OPEN_GROUP_PARAM)
            for (const group of open) next.append(OPEN_GROUP_PARAM, group)
            return next
        }, { replace: true })
    }

    if (groups.length === 0) {
        return (
            <div className="rounded-lg border bg-surface">
                <EmptyState
                    icon={Puzzle}
                    title="No custom resources in this cluster"
                    description="Nothing has added its own kinds here. Operators and controllers such as cert-manager or Argo CD do that when they are installed."
                />
            </div>
        )
    }

    return (
        <section className="space-y-3">
            <div className="flex min-h-9 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-sm tabular-nums text-muted-foreground" aria-live={isSearching ? 'polite' : undefined}>
                    {formatCount(kindCount, KIND_NOUN)} in {formatCount(visible.length, GROUP_NOUN)}
                </p>
                <div className="relative w-full sm:w-64">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                    <Input
                        type="search"
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                        placeholder="Search groups and kinds…"
                        aria-label="Search groups and kinds"
                        className="pl-9 pr-9 [&::-webkit-search-cancel-button]:hidden"
                        spellCheck={false}
                        autoComplete="off"
                    />
                    {search ? (
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            className="absolute right-0.5 top-0.5 text-muted-foreground"
                            onClick={() => setSearch('')}
                            aria-label="Clear search"
                        >
                            <X className="h-4 w-4" aria-hidden="true" />
                        </Button>
                    ) : null}
                </div>
            </div>

            {visible.length === 0 ? (
                <div className="rounded-lg border bg-surface">
                    <EmptyState
                        icon={SearchX}
                        title={`No groups or kinds match "${search.trim()}"`}
                        action={<Button variant="outline" size="sm" onClick={() => setSearch('')}>Clear search</Button>}
                    />
                </div>
            ) : (
                <ul className="divide-y overflow-hidden rounded-lg border bg-surface">
                    {visible.map((group) => (
                        <GroupSection
                            key={group.name}
                            group={group}
                            // A search opens every group it finds something in.
                            open={term !== '' || expanded.has(group.name)}
                            onToggle={term !== '' ? undefined : () => toggle(group.name)}
                        />
                    ))}
                </ul>
            )}
        </section>
    )
}

/** Stands in for the list while it loads, in the same box. */
export function CRDGroupListSkeleton() {
    return (
        <div className="space-y-3" aria-busy="true" aria-label="Loading custom resources">
            <div className="flex min-h-9 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex h-5 items-center"><Skeleton className="h-4 w-32" /></div>
                <Skeleton className="h-9 w-full sm:w-64" />
            </div>
            <div className="divide-y rounded-lg border bg-surface">
                {Array.from({ length: 8 }, (_, row) => (
                    <div key={row} className="flex h-11 items-center gap-2 px-4">
                        <Skeleton className="h-4 w-4" />
                        <Skeleton className="h-4" style={{ width: `${[32, 24, 40, 28][row % 4]}%` }} />
                    </div>
                ))}
            </div>
        </div>
    )
}
