import type { PrinterColumn } from '@/api'
import { ageColumn, Dash, nameColumn, namespaceColumn, TextOrDash } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { formatDateTime } from '@/lib/format'
import { compileJsonPath } from './jsonPath'

/*
 * Custom resources have no fixed shape: the columns of their table come from the kind's printer
 * columns (what `kubectl get` prints), each a JSONPath into the object. This module turns those
 * into `DataTable` columns and the objects into rows with every cell already worked out, so
 * sorting and searching never evaluate a path.
 */

export type CustomResource = Record<string, unknown>

interface Cell {
    /** What the cell shows; `''` when the object has no value there. */
    text: string
    /** Full value for the tooltip, when it says more than `text`. */
    title?: string
    /** What the column sorts by. */
    order: number | string
}

export interface CustomResourceRow {
    key: string
    name: string
    /** `''` for objects of a cluster-scoped kind. */
    namespace: string
    age: string
    /** `metadata.creationTimestamp`, or `''`. */
    created: string
    cells: Record<string, Cell>
    searchText: string
    /** The object as the API returned it. */
    object: CustomResource
}

export const CUSTOM_RESOURCE_NOUN = { one: 'object', other: 'objects' }
export const customResourceKey = (row: CustomResourceRow) => row.key
export const customResourceSearchText = (row: CustomResourceRow) => row.searchText
export const customResourceRowLabel = (row: CustomResourceRow) => `Open details for ${row.name}`

const isNameColumn = (column: PrinterColumn) => column.jsonPath === '.metadata.name'
const isNamespaceColumn = (column: PrinterColumn) => column.jsonPath === '.metadata.namespace'
const isCreationColumn = (column: PrinterColumn) => column.type === 'date' && column.jsonPath === '.metadata.creationTimestamp'
const isNumeric = (column: PrinterColumn) => column.type === 'integer' || column.type === 'number'

/** True when the API listed the kind as namespaced: it adds a Namespace column only then. */
export function hasNamespaceColumn(columns: PrinterColumn[] | undefined): boolean {
    return (columns ?? []).some(isNamespaceColumn)
}

/** The kind's own columns, without the name, namespace and age that every kind has. */
export function extraColumns(columns: PrinterColumn[] | undefined): PrinterColumn[] {
    return (columns ?? []).filter((column) => !isNameColumn(column) && !isNamespaceColumn(column) && !isCreationColumn(column))
}

function record(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function text(value: unknown): string {
    if (value === null || value === undefined) return ''
    if (typeof value === 'string') return value
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    return JSON.stringify(value)
}

/** The same rounding the API uses for ages (`45s`, `12m`, `3h`, `9d`, `2y`); a time still to come reads `in 3d`. */
export function ageSince(timestamp: string, now: number): string {
    const time = Date.parse(timestamp)
    if (Number.isNaN(time)) return ''
    const seconds = Math.floor(Math.abs(now - time) / 1000)
    const amount = seconds >= 31_536_000 ? `${Math.floor(seconds / 31_536_000)}y`
        : seconds >= 86_400 ? `${Math.floor(seconds / 86_400)}d`
            : seconds >= 3_600 ? `${Math.floor(seconds / 3_600)}h`
                : seconds >= 60 ? `${Math.floor(seconds / 60)}m`
                    : `${seconds}s`
    return time > now ? `in ${amount}` : amount
}

/** One printer column's value for one object, as kubectl would print it: the first thing the path finds. */
export function printerCell(column: PrinterColumn, read: (object: unknown) => unknown[], object: unknown, now: number): Cell {
    const value = read(object).find((found) => found !== null)
    if (value === undefined) return { text: '', order: isNumeric(column) ? Number.NEGATIVE_INFINITY : '' }

    if (column.type === 'date' && typeof value === 'string') {
        const age = ageSince(value, now)
        if (age) return { text: age, title: formatDateTime(value) || value, order: value }
    }
    if (isNumeric(column) && typeof value === 'number') return { text: String(value), order: value }
    const shown = text(value)
    return { text: shown, order: isNumeric(column) ? Number.NEGATIVE_INFINITY : shown }
}

export interface CustomResourceTable {
    columns: Column<CustomResourceRow>[]
    toRows: (items: CustomResource[], now: number) => CustomResourceRow[]
}

/** Later columns give way first as the table gets narrower. */
const HIDE_BELOW: Column<CustomResourceRow>['hideBelow'][] = [undefined, undefined, 'sm', 'md', 'lg']

/**
 * Builds the table for one kind. Columns the kind marks with a priority above 0 are left to the
 * detail sheet, as `kubectl get` leaves them to `-o wide`.
 */
export function buildCustomResourceTable(printerColumns: PrinterColumn[] | undefined, showNamespace: boolean): CustomResourceTable {
    const shown = extraColumns(printerColumns)
        .filter((column) => !column.priority || column.priority <= 0)
        .map((column, index) => ({ column, key: `column-${index}`, read: compileJsonPath(column.jsonPath) }))

    const textColumns = shown.filter(({ column }) => !isNumeric(column) && column.type !== 'date' && column.type !== 'boolean').length
    const textWidth = `${Math.max(10, Math.min(16, Math.floor(48 / Math.max(1, textColumns))))}%`

    const columns: Column<CustomResourceRow>[] = [
        nameColumn<CustomResourceRow>(),
        ...(showNamespace ? [namespaceColumn<CustomResourceRow>({ title: (row) => row.namespace || undefined, render: (row) => <TextOrDash value={row.namespace} /> })] : []),
        ...shown.map(({ column, key }, index): Column<CustomResourceRow> => {
            const compact = isNumeric(column) || column.type === 'date' || column.type === 'boolean'
            return {
                key,
                header: column.name,
                // Room for the header and its sort arrow.
                width: compact ? `${Math.max(6, Math.ceil(column.name.length * 0.55 + 3))}rem` : textWidth,
                align: isNumeric(column) ? 'right' : 'left',
                sortable: true,
                sortingFn: (a, b) => {
                    const left = a.cells[key].order
                    const right = b.cells[key].order
                    if (typeof left === 'number' && typeof right === 'number') return left - right
                    // Dates ascend newest first, like every age column.
                    if (column.type === 'date') return String(right).localeCompare(String(left))
                    return String(left).localeCompare(String(right), undefined, { numeric: true })
                },
                hideBelow: HIDE_BELOW[index] ?? (index < HIDE_BELOW.length ? undefined : 'xl'),
                className: isNumeric(column) || column.type === 'date' ? 'tabular-nums text-muted-foreground' : 'text-muted-foreground',
                title: (row) => row.cells[key].title ?? (row.cells[key].text || undefined),
                render: (row) => (row.cells[key].text ? row.cells[key].text : <Dash />),
            }
        }),
        ageColumn<CustomResourceRow>({
            sortingFn: (a, b) => b.created.localeCompare(a.created),
            title: (row) => formatDateTime(row.created) || undefined,
            render: (row) => <TextOrDash value={row.age} />,
        }),
    ]

    const toRows = (items: CustomResource[], now: number): CustomResourceRow[] =>
        items.map((object, index) => {
            const metadata = record(object.metadata)
            const name = text(metadata.name)
            const namespace = text(metadata.namespace)
            const created = text(metadata.creationTimestamp)
            const cells: Record<string, Cell> = {}
            for (const { column, key, read } of shown) cells[key] = printerCell(column, read, object, now)
            return {
                key: text(metadata.uid) || `${namespace}/${name}/${index}`,
                name,
                namespace,
                age: ageSince(created, now),
                created,
                cells,
                searchText: [name, namespace, ...Object.values(cells).map((cell) => cell.text)].join(' '),
                object,
            }
        })

    return { columns, toRows }
}
