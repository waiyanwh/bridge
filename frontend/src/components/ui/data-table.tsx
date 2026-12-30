import * as React from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, Search, SearchX, X, type LucideIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState, StaleNotice } from '@/components/ui/state'
import { useIsDesktop } from '@/hooks/useMediaQuery'
import { formatCount, formatNumber, type Noun } from '@/lib/format'
import { cn } from '@/lib/utils'

export interface Column<T> {
    key: string
    header: string
    /** Column width in the fixed layout, e.g. `'28%'` or `'7rem'`. Columns without one share what is left. */
    width?: string
    align?: 'left' | 'center' | 'right'
    render?: (item: T) => React.ReactNode
    /** Full text of the cell, shown on hover when the cell is cut off. Defaults to the raw value for columns without `render`. */
    title?: (item: T) => string | undefined
    className?: string
    sortable?: boolean
    sortingFn?: (a: T, b: T) => number
    /** Leave this column out of the stacked layout used on narrow screens. */
    mobileHidden?: boolean
    /** The column that identifies the row. Its cell becomes the row's keyboard target. Defaults to the first column. */
    primary?: boolean
    /** Let the cell lay out its own content (badge lists, multi-line text) instead of cutting it to one line. */
    wrap?: boolean
    /**
     * Drop this column when the table itself is narrower than the named width, so the columns that
     * remain keep room to breathe: `sm` 560px, `md` 720px, `lg` 920px, `xl` 1120px. The detail
     * sheet still shows the value. Never set it on the primary column. Below `sm` the table is a
     * stack of cards, which show every column that is not `mobileHidden`.
     */
    hideBelow?: keyof typeof COLUMN_BREAKPOINTS
}

const COLUMN_BREAKPOINTS = { sm: 560, md: 720, lg: 920, xl: 1120 } as const
/** Below this the names in the primary column are cut too short to tell rows apart. */
const MIN_FLEXIBLE_REM = 12

export interface SortConfig {
    key: string
    direction: 'asc' | 'desc'
}

/** The parts of a TanStack Query result the table needs. Pass the query itself. */
export interface DataTableQuery {
    isPending: boolean
    isError: boolean
    error: Error | null
    isFetching: boolean
    refetch: () => unknown
}

export interface DataTableEmpty {
    icon?: LucideIcon
    title: string
    description?: React.ReactNode
    action?: React.ReactNode
}

interface DataTableProps<T> {
    /** Rows, or `undefined` while nothing has loaded yet. */
    data: T[] | undefined
    /** Keep this array stable (module constant or `useMemo`), otherwise every row re-renders on every poll. */
    columns: Column<T>[]
    keyExtractor: (item: T) => string
    /** What a row is, for the count and the built-in messages: `{ one: 'pod', other: 'pods' }`. */
    itemName?: Noun
    /** The query that loads `data`. Supplies loading, error and retry in one go. */
    query?: DataTableQuery
    isLoading?: boolean
    error?: string | null
    onRetry?: () => void
    searchPlaceholder?: string
    searchKey?: keyof T
    searchValue?: (item: T) => string
    onRowClick?: (item: T) => void
    rowLabel?: (item: T) => string
    /** Key of the row whose details are open, so it stays highlighted behind the sheet. */
    selectedKey?: string | null
    mobileRender?: (item: T) => React.ReactNode
    /** One-line description for the default empty state. */
    emptyMessage?: string
    empty?: DataTableEmpty
    defaultSort?: SortConfig
    /** Extra filters, shown beside the search box. */
    toolbar?: React.ReactNode
    /** Rows rendered at first, and added each time the end of the list comes into view. */
    pageSize?: number
    className?: string
}

export function processResourceData<T>({
    data,
    columns,
    searchQuery,
    searchKey,
    searchValue,
    sortConfig,
}: {
    data: T[]
    columns: Column<T>[]
    searchQuery: string
    searchKey?: keyof T
    searchValue?: (item: T) => string
    sortConfig: SortConfig | null
}) {
    const query = searchQuery.trim().toLowerCase()
    const filtered = query
        ? data.filter((item) => {
            const value = searchValue
                ? searchValue(item)
                : searchKey
                    ? String(item[searchKey] ?? '')
                    : ''
            return value.toLowerCase().includes(query)
        })
        : [...data]

    if (!sortConfig) return filtered
    const column = columns.find((candidate) => candidate.key === sortConfig.key)
    return filtered.sort((a, b) => {
        let comparison: number
        if (column?.sortingFn) {
            comparison = column.sortingFn(a, b)
        } else {
            const left = (a as Record<string, unknown>)[sortConfig.key]
            const right = (b as Record<string, unknown>)[sortConfig.key]
            if (typeof left === 'number' && typeof right === 'number') comparison = left - right
            else comparison = String(left ?? '').localeCompare(String(right ?? ''), undefined, { numeric: true })
        }
        return sortConfig.direction === 'asc' ? comparison : -comparison
    })
}

const DEFAULT_NOUN: Noun = { one: 'item', other: 'items' }
const DEFAULT_PAGE_SIZE = 100
const SKELETON_ROWS = 8
const SKELETON_WIDTHS = [68, 44, 56, 36, 62, 48]
const NO_ROWS: never[] = []

/** Always calls the newest version of a callback without changing identity, so memoized rows stay memoized. */
function useLatest<T>(value: T) {
    const ref = React.useRef(value)
    React.useEffect(() => {
        ref.current = value
    })
    return ref
}

/**
 * The columns a table of this width (in px) has room for, or `null` when it has room for none and
 * should be a stack of cards. A table that is just past a breakpoint can still squeeze its name
 * column until rows look alike: optional columns then go, the least important first.
 */
export function columnsForWidth<T>(columns: Column<T>[], width: number, rem: number): Column<T>[] | null {
    if (width < COLUMN_BREAKPOINTS.sm) return null
    const breakpoint = (column: Column<T>): number => (column.hideBelow ? COLUMN_BREAKPOINTS[column.hideBelow] : 0)
    let visible = columns.filter((column) => breakpoint(column) <= width)
    // What the columns without a width of their own (the primary one, as a rule) are left with.
    const room = () => {
        const taken = visible.reduce((sum, { width: value }) => (
            value ? sum + parseFloat(value) * (value.endsWith('%') ? width / 100 : rem) : sum
        ), 0)
        return (width - taken) / Math.max(1, visible.filter((column) => !column.width).length)
    }
    while (room() < MIN_FLEXIBLE_REM * rem) {
        const least = Math.max(...visible.map(breakpoint))
        if (least === 0) break
        const dropped = visible.map(breakpoint).lastIndexOf(least)
        visible = visible.filter((_, index) => index !== dropped)
    }
    return visible
}

/**
 * Follows the width of the table's frame and returns the columns to show, or `null` for cards.
 * It only changes when a column comes or goes, so resizing the window does not re-render the rows
 * on every frame. `undefined` until the first measurement, which happens before the first paint.
 */
function useFittingColumns<T>(ref: React.RefObject<HTMLElement>, columns: Column<T>[]): Column<T>[] | null | undefined {
    const [keys, setKeys] = React.useState<string | null | undefined>(undefined)
    React.useLayoutEffect(() => {
        const element = ref.current
        if (!element) return
        const measure = () => {
            const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
            const fitting = columnsForWidth(columns, element.clientWidth, rem)
            setKeys(fitting && JSON.stringify(fitting.map((column) => column.key)))
        }
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(element)
        return () => observer.disconnect()
    }, [ref, columns])
    return React.useMemo(() => {
        if (!keys) return keys as null | undefined
        const shown = new Set<string>(JSON.parse(keys))
        return columns.filter((column) => shown.has(column.key))
    }, [columns, keys])
}

function rawText(item: unknown, key: string): string {
    const value = (item as Record<string, unknown>)[key]
    return value === null || value === undefined ? '' : String(value)
}

function alignClass(align: Column<unknown>['align']) {
    return align === 'center' ? 'text-center' : align === 'right' ? 'text-right' : 'text-left'
}

interface RowProps<T> {
    item: T
    columns: Column<T>[]
    primaryIndex: number
    interactive: boolean
    selected: boolean
    onActivate: (item: T) => void
    getLabel: (item: T) => string
}

function DataRowInner<T>({ item, columns, primaryIndex, interactive, selected, onActivate, getLabel }: RowProps<T>) {
    return (
        <tr
            data-state={selected ? 'selected' : undefined}
            onClick={interactive ? () => onActivate(item) : undefined}
            className={cn(
                'border-b border-border last:border-0 hover:bg-muted/50 data-[state=selected]:bg-accent/60',
                interactive && 'cursor-pointer'
            )}
        >
            {columns.map((column, index) => {
                const content = column.render ? column.render(item) : rawText(item, column.key)
                const title = column.title ? column.title(item) : column.render ? undefined : rawText(item, column.key)
                return (
                    <td
                        key={column.key}
                        className={cn('h-11 px-4 py-2 align-middle text-sm', alignClass(column.align), column.className)}
                    >
                        {interactive && index === primaryIndex ? (
                            // The row stays a real table row for screen readers; this button is its keyboard target.
                            <button
                                type="button"
                                title={title}
                                aria-label={getLabel(item)}
                                onClick={(event) => {
                                    event.stopPropagation()
                                    onActivate(item)
                                }}
                                className="block w-full min-w-0 select-text truncate rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                            >
                                {content}
                            </button>
                        ) : column.wrap ? content : (
                            <div className="truncate" title={title}>{content}</div>
                        )}
                    </td>
                )
            })}
        </tr>
    )
}

const DataRow = React.memo(DataRowInner) as typeof DataRowInner

export function DataTable<T>({
    data,
    columns: allColumns,
    keyExtractor,
    itemName = DEFAULT_NOUN,
    query,
    isLoading: isLoadingProp,
    error: errorProp,
    onRetry: onRetryProp,
    searchPlaceholder,
    searchKey,
    searchValue,
    onRowClick,
    rowLabel,
    selectedKey,
    mobileRender,
    emptyMessage,
    empty,
    defaultSort,
    toolbar,
    pageSize = DEFAULT_PAGE_SIZE,
    className,
}: DataTableProps<T>) {
    const isWideScreen = useIsDesktop()
    const frameRef = React.useRef<HTMLDivElement>(null)
    const fitting = useFittingColumns(frameRef, allColumns)
    // Cards or columns depends on the room the table has, not on the window: beside the sidebar or in a
    // sheet it can be far narrower. The window is only the guess for the render before the measurement.
    const isTable = fitting === undefined ? isWideScreen : fitting !== null
    const columns = fitting ?? allColumns
    const [searchQuery, setSearchQuery] = React.useState('')
    const deferredQuery = React.useDeferredValue(searchQuery)
    const [sortConfig, setSortConfig] = React.useState<SortConfig | null>(defaultSort ?? null)
    const [limit, setLimit] = React.useState(pageSize)

    const rows = data ?? (NO_ROWS as T[])
    const hasData = data !== undefined
    const errorMessage = errorProp ?? (query?.isError ? query.error?.message || 'The request failed.' : null)
    const isLoading = !hasData && !errorMessage && (isLoadingProp ?? query?.isPending ?? true)
    const isFetching = query?.isFetching ?? false
    const onRetry = onRetryProp ?? (query ? () => { void query.refetch() } : undefined)
    const searchable = Boolean(searchKey || searchValue)

    const searchValueRef = useLatest(searchValue)
    const onRowClickRef = useLatest(onRowClick)
    const rowLabelRef = useLatest(rowLabel)

    const processed = React.useMemo(() => processResourceData({
        data: rows,
        columns: allColumns,
        searchQuery: deferredQuery,
        searchKey,
        searchValue: searchValueRef.current ? (item: T) => searchValueRef.current!(item) : undefined,
        sortConfig,
    }), [rows, allColumns, deferredQuery, searchKey, sortConfig, searchValueRef])

    const visible = processed.length > limit ? processed.slice(0, limit) : processed
    const hiddenCount = processed.length - visible.length

    const activate = React.useCallback((item: T) => onRowClickRef.current?.(item), [onRowClickRef])
    const getLabel = React.useCallback(
        (item: T) => rowLabelRef.current?.(item) ?? `Open ${itemName.one} details`,
        [rowLabelRef, itemName.one]
    )

    const primaryIndex = Math.max(0, columns.findIndex((column) => column.primary))
    const interactive = Boolean(onRowClick)

    const updateSearch = (value: string) => {
        setSearchQuery(value)
        setLimit(pageSize)
    }

    const toggleSort = (key: string) => {
        setLimit(pageSize)
        setSortConfig((current) => {
            if (current?.key !== key) return { key, direction: 'asc' }
            if (current.direction === 'asc') return { key, direction: 'desc' }
            return null
        })
    }

    // Render more rows shortly before the end of the list scrolls into view.
    const sentinelRef = React.useRef<HTMLDivElement>(null)
    React.useEffect(() => {
        const sentinel = sentinelRef.current
        if (!sentinel || hiddenCount <= 0) return
        const observer = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) setLimit((current) => current + pageSize)
            },
            { rootMargin: '600px 0px' }
        )
        observer.observe(sentinel)
        return () => observer.disconnect()
    }, [hiddenCount, pageSize])

    const plural = itemName.other
    const isSearching = searchQuery.trim().length > 0
    const showError = Boolean(errorMessage) && !hasData
    const showStale = Boolean(errorMessage) && hasData
    const showEmpty = hasData && !showError && rows.length === 0
    const showNoMatch = hasData && rows.length > 0 && processed.length === 0

    const state: React.ReactNode = showError ? (
        <ErrorState
            title={`Couldn't load ${plural}`}
            error={query?.error ?? undefined}
            message={errorMessage ?? undefined}
            onRetry={onRetry}
            isRetrying={isFetching}
        />
    ) : showEmpty ? (
        <EmptyState
            icon={empty?.icon}
            title={empty?.title ?? `No ${plural}`}
            description={empty?.description ?? emptyMessage}
            action={empty?.action}
        />
    ) : showNoMatch ? (
        <EmptyState
            icon={SearchX}
            title={`No ${plural} match "${searchQuery.trim()}"`}
            action={
                <Button variant="outline" size="sm" onClick={() => updateSearch('')}>
                    Clear search
                </Button>
            }
        />
    ) : null

    const countLabel = isLoading
        ? null
        : !hasData
            ? ''
            : isSearching
                ? `${formatNumber(processed.length)} of ${formatCount(rows.length, itemName)}`
                : formatCount(rows.length, itemName)

    return (
        <section ref={frameRef} className={cn('space-y-3', className)} aria-busy={isLoading || undefined}>
            <div className="flex min-h-9 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="shrink-0 whitespace-nowrap text-sm text-muted-foreground" aria-live={isSearching ? 'polite' : undefined}>
                    {countLabel === null ? <Skeleton className="h-4 w-20" /> : countLabel}
                </div>
                {searchable || toolbar ? (
                    <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center">
                        {toolbar}
                        {searchable ? (
                            <div className="relative w-full sm:w-64">
                                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                                <Input
                                    type="search"
                                    value={searchQuery}
                                    onChange={(event) => updateSearch(event.target.value)}
                                    placeholder={searchPlaceholder ?? `Search ${plural}…`}
                                    aria-label={searchPlaceholder ?? `Search ${plural}`}
                                    className="pl-9 pr-9 [&::-webkit-search-cancel-button]:hidden [@media(pointer:coarse)]:pr-11"
                                    spellCheck={false}
                                    autoComplete="off"
                                />
                                {searchQuery ? (
                                    <Button
                                        variant="ghost"
                                        size="icon-sm"
                                        className="absolute right-0.5 top-1/2 -translate-y-1/2 text-muted-foreground [@media(pointer:coarse)]:right-0"
                                        onClick={() => updateSearch('')}
                                        aria-label="Clear search"
                                    >
                                        <X className="h-4 w-4" aria-hidden="true" />
                                    </Button>
                                ) : null}
                            </div>
                        ) : null}
                    </div>
                ) : null}
            </div>

            {showStale ? (
                <StaleNotice error={query?.error ?? errorMessage} onRetry={onRetry} isRetrying={isFetching}>
                    Showing the last data Bridge received.
                </StaleNotice>
            ) : null}

            {isTable ? (
                // `overflow-clip` rounds the corners without becoming a scroll container, which keeps the header sticky.
                <div className="overflow-clip rounded-lg border bg-surface">
                    <table className="w-full table-fixed border-collapse text-sm">
                        <colgroup>
                            {columns.map((column) => <col key={column.key} style={{ width: column.width }} />)}
                        </colgroup>
                        <thead>
                            <tr>
                                {columns.map((column) => {
                                    const sorted = sortConfig?.key === column.key ? sortConfig.direction : undefined
                                    return (
                                        <th
                                            key={column.key}
                                            scope="col"
                                            aria-sort={sorted ? (sorted === 'asc' ? 'ascending' : 'descending') : column.sortable ? 'none' : undefined}
                                            className={cn(
                                                'sticky top-0 z-10 h-10 truncate bg-muted px-4 text-xs font-medium text-muted-foreground shadow-[inset_0_-1px_0_hsl(var(--border))]',
                                                alignClass(column.align)
                                            )}
                                        >
                                            {column.sortable ? (
                                                <button
                                                    type="button"
                                                    onClick={() => toggleSort(column.key)}
                                                    className="-mx-1 inline-flex h-7 max-w-full items-center gap-1 rounded px-1 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                >
                                                    <span className="truncate">{column.header}</span>
                                                    {sorted === 'asc' ? <ArrowUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> :
                                                        sorted === 'desc' ? <ArrowDown className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> :
                                                            <ArrowUpDown className="h-3.5 w-3.5 shrink-0 opacity-50" aria-hidden="true" />}
                                                </button>
                                            ) : column.header}
                                        </th>
                                    )
                                })}
                            </tr>
                        </thead>
                        <tbody>
                            {isLoading ? (
                                // Same row height as real rows, so the table does not jump when data arrives.
                                Array.from({ length: SKELETON_ROWS }, (_, row) => (
                                    <tr key={row} className="border-b border-border last:border-0">
                                        {columns.map((column, index) => (
                                            <td key={column.key} className="h-11 px-4 py-2">
                                                <Skeleton
                                                    className={cn('h-4', column.align === 'right' && 'ml-auto', column.align === 'center' && 'mx-auto')}
                                                    style={{ width: `${SKELETON_WIDTHS[(row + index) % SKELETON_WIDTHS.length]}%` }}
                                                />
                                            </td>
                                        ))}
                                    </tr>
                                ))
                            ) : state ? (
                                <tr>
                                    <td colSpan={columns.length}>{state}</td>
                                </tr>
                            ) : (
                                visible.map((item) => {
                                    const key = keyExtractor(item)
                                    return (
                                        <DataRow
                                            key={key}
                                            item={item}
                                            columns={columns}
                                            primaryIndex={primaryIndex}
                                            interactive={interactive}
                                            selected={selectedKey === key}
                                            onActivate={activate}
                                            getLabel={getLabel}
                                        />
                                    )
                                })
                            )}
                        </tbody>
                    </table>
                </div>
            ) : (
                <div className="space-y-2">
                    {isLoading ? (
                        Array.from({ length: 4 }, (_, row) => (
                            <div key={row} className="space-y-3 rounded-lg border bg-surface p-4">
                                <Skeleton className="h-4 w-2/3" />
                                <Skeleton className="h-4 w-1/2" />
                                <Skeleton className="h-4 w-1/3" />
                            </div>
                        ))
                    ) : state ? (
                        <div className="rounded-lg border bg-surface">{state}</div>
                    ) : (
                        visible.map((item) => {
                            const key = keyExtractor(item)
                            const body = mobileRender ? mobileRender(item) : (
                                <dl className="grid grid-cols-[minmax(5.5rem,auto)_minmax(0,1fr)] gap-x-3 gap-y-2">
                                    {allColumns.filter((column) => !column.mobileHidden).map((column) => (
                                        <React.Fragment key={column.key}>
                                            <dt className="text-xs text-muted-foreground">{column.header}</dt>
                                            <dd className={cn('min-w-0 text-right text-sm [overflow-wrap:anywhere]', column.className, column.primary && 'font-medium')}>
                                                {column.render ? column.render(item) : rawText(item, column.key)}
                                            </dd>
                                        </React.Fragment>
                                    ))}
                                </dl>
                            )
                            return interactive ? (
                                <button
                                    key={key}
                                    type="button"
                                    onClick={() => activate(item)}
                                    aria-label={getLabel(item)}
                                    data-state={selectedKey === key ? 'selected' : undefined}
                                    className="motion-press block w-full select-text rounded-lg border bg-surface p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=selected]:bg-accent/60"
                                >
                                    {body}
                                </button>
                            ) : (
                                <div key={key} className="rounded-lg border bg-surface p-4">{body}</div>
                            )
                        })
                    )}
                </div>
            )}

            {hiddenCount > 0 ? (
                <div ref={sentinelRef} className="flex justify-center pt-1">
                    <Button variant="outline" size="sm" onClick={() => setLimit((current) => current + pageSize)}>
                        Show {formatNumber(Math.min(pageSize, hiddenCount))} more
                        <span className="text-muted-foreground">({formatNumber(hiddenCount)} not shown)</span>
                    </Button>
                </div>
            ) : null}
        </section>
    )
}

export const ResourceTable = DataTable
