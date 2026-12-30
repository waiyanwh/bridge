import { useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { formatCount, type Noun } from '@/lib/format'

interface CappedProps<T> {
    items: T[]
    /** Items shown before the rest is asked for. */
    limit: number
    noun: Noun
    /** Renders the items that are visible now. */
    children: (visible: T[]) => ReactNode
}

/**
 * The first items of a list that has no upper bound, with a button for the rest. Mount it with a
 * `key` per resource, so a list that was expanded does not stay expanded for the next one.
 */
export function Capped<T>({ items, limit, noun, children }: CappedProps<T>) {
    const [showAll, setShowAll] = useState(false)
    const visible = showAll ? items : items.slice(0, limit)
    return (
        <div className="space-y-2">
            {children(visible)}
            {visible.length < items.length ? (
                <Button variant="outline" size="sm" onClick={() => setShowAll(true)}>
                    Show all {formatCount(items.length, noun)}
                </Button>
            ) : null}
        </div>
    )
}
