import type { Column } from '@/components/ui/data-table'
import { compareAge } from '@/lib/format'

/*
 * Columns every resource list shares. Using these keeps names, namespaces and ages looking and
 * sorting the same on all pages.
 */

/** The identifying column: monospace, takes the remaining width, and is the row's keyboard target. */
export function nameColumn<T extends { name: string }>(overrides: Partial<Column<T>> = {}): Column<T> {
    return {
        key: 'name',
        header: 'Name',
        primary: true,
        sortable: true,
        className: 'font-mono text-[0.8125rem]',
        ...overrides,
    }
}

export function namespaceColumn<T extends { namespace: string }>(overrides: Partial<Column<T>> = {}): Column<T> {
    return {
        key: 'namespace',
        header: 'Namespace',
        // Fits the header and names such as `ingress-nginx`; a percentage would cut both in a narrow table.
        width: '9rem',
        sortable: true,
        className: 'text-muted-foreground',
        ...overrides,
    }
}

/** Age as reported by the API (`3d`, `12h`), sorted by duration rather than as text. */
export function ageColumn<T extends { age: string }>(overrides: Partial<Column<T>> = {}): Column<T> {
    return {
        key: 'age',
        header: 'Age',
        width: '5.5rem',
        sortable: true,
        sortingFn: (a, b) => compareAge(a.age, b.age),
        className: 'text-muted-foreground',
        ...overrides,
    }
}

/**
 * Returns `columns` with a Namespace column after the name. Use it for the "all namespaces" view;
 * when a single namespace is selected the column would repeat the same value on every row.
 */
export function withNamespaceColumn<T extends { namespace: string }>(columns: Column<T>[]): Column<T>[] {
    const index = Math.max(0, columns.findIndex((column) => column.primary)) + 1
    return [...columns.slice(0, index), namespaceColumn<T>(), ...columns.slice(index)]
}
