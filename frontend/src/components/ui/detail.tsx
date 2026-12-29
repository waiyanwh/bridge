import * as React from 'react'
import { cn } from '@/lib/utils'

/*
 * Building blocks for detail sheets, so every resource reads the same way:
 * a titled section, a label/value grid, and a list of key/value pairs.
 * All of them wrap long values instead of overflowing; names in a cluster are unbounded.
 */

interface DetailSectionProps {
    title: string
    /** Sits at the right of the title, e.g. a count or a small action. */
    action?: React.ReactNode
    children: React.ReactNode
    className?: string
}

export function DetailSection({ title, action, children, className }: DetailSectionProps) {
    return (
        <section className={cn('space-y-2', className)}>
            <div className="flex min-h-7 items-center justify-between gap-2">
                <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h3>
                {action}
            </div>
            {children}
        </section>
    )
}

/** Labels have one fixed width, so the values of all sections in a sheet line up. A longer label wraps. */
export function DetailList({ className, ...props }: React.HTMLAttributes<HTMLDListElement>) {
    return (
        <dl
            className={cn('grid grid-cols-[8rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm', className)}
            {...props}
        />
    )
}

interface DetailItemProps {
    label: string
    children: React.ReactNode
    /** Render the value in the monospace face, for names, IPs and identifiers. */
    mono?: boolean
}

export function DetailItem({ label, children, mono = false }: DetailItemProps) {
    return (
        <>
            <dt className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">{label}</dt>
            <dd className={cn('min-w-0 [overflow-wrap:anywhere]', mono && 'font-mono text-[0.8125rem]')}>
                {children === null || children === undefined || children === '' ? (
                    <span className="text-muted-foreground">None</span>
                ) : children}
            </dd>
        </>
    )
}

interface KeyValueListProps {
    entries: Record<string, string> | undefined | null
    /** Shown when there are no entries. */
    emptyLabel?: string
    className?: string
}

/** Labels, annotations, selectors: `key = value` chips that wrap, so the full text is readable without hovering. */
export function KeyValueList({ entries, emptyLabel = 'None', className }: KeyValueListProps) {
    const pairs = Object.entries(entries ?? {})
    if (pairs.length === 0) {
        return <p className="text-sm text-muted-foreground">{emptyLabel}</p>
    }
    return (
        <ul className={cn('flex flex-wrap items-start gap-1.5', className)}>
            {pairs.map(([key, value]) => (
                <li
                    key={key}
                    // Annotations can hold whole manifests: past eight lines a value scrolls in its own chip.
                    className="max-h-[8.5rem] max-w-full overflow-y-auto rounded-md border bg-muted/50 px-2 py-0.5 font-mono text-xs [overflow-wrap:anywhere]"
                >
                    <span className="text-muted-foreground">{key}</span>
                    {value ? <span className="text-foreground">={value}</span> : null}
                </li>
            ))}
        </ul>
    )
}
