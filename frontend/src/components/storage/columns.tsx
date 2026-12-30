import { Dash, TextOrDash } from '@/components/resource'
import type { Column } from '@/components/ui/data-table'
import { StatusDot } from '@/components/ui/status-dot'
import { phaseTone } from '@/lib/status'
import { compareQuantity } from './quantity'
import { accessModeName } from './terms'

/* Columns that volume claims and persistent volumes share, so both lists read and sort alike. */

/** The phase (`Bound`, `Pending`, `Released`, …) as a status dot with its name. */
export function statusColumn<T extends { status: string }>(overrides: Partial<Column<T>> = {}): Column<T> {
    return {
        key: 'status',
        header: 'Status',
        width: '8rem',
        sortable: true,
        title: (item) => item.status || undefined,
        render: (item) => <StatusDot tone={phaseTone(item.status)} label={item.status || 'Unknown'} />,
        ...overrides,
    }
}

/** Size as the API reports it (`10Gi`), right-aligned and sorted by amount rather than as text. */
export function capacityColumn<T extends { capacity: string }>(overrides: Partial<Column<T>> = {}): Column<T> {
    return {
        key: 'capacity',
        header: 'Capacity',
        width: '7rem',
        align: 'right',
        sortable: true,
        sortingFn: (a, b) => compareQuantity(a.capacity, b.capacity),
        className: 'tabular-nums',
        title: (item) => item.capacity || undefined,
        render: (item) => <TextOrDash value={item.capacity} />,
        ...overrides,
    }
}

/** Access modes in their short form (`RWO, ROX`); the full names are in the tooltip. */
export function accessModesColumn<T extends { accessModes: string[] }>(overrides: Partial<Column<T>> = {}): Column<T> {
    return {
        key: 'accessModes',
        header: 'Access modes',
        width: '8.5rem',
        className: 'text-muted-foreground',
        title: (item) => (item.accessModes ?? []).map(accessModeName).join(', ') || undefined,
        render: (item) => (item.accessModes?.length ? item.accessModes.join(', ') : <Dash />),
        ...overrides,
    }
}
