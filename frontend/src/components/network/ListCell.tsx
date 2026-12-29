import { Dash } from '@/components/resource'
import { Badge } from '@/components/ui/badge'
import { cn } from '@/lib/utils'

interface ListCellProps {
    items: string[] | undefined | null
    /** How many items are spelled out before the rest is counted. */
    visible?: number
    /** Classes for the text, e.g. the monospace face for ports. */
    className?: string
}

/**
 * A list in one line: the first items and a count of the rest, the way `ImagesCell` shows
 * images. The whole list is in the tooltip; a cell must not grow with the number of ports or hosts.
 */
export function ListCell({ items, visible = 1, className }: ListCellProps) {
    if (!items || items.length === 0) return <Dash />
    const hidden = items.length - Math.min(visible, items.length)
    return (
        <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 align-middle" title={items.join('\n')}>
            <span className={cn('truncate', className)}>{items.slice(0, visible).join(', ')}</span>
            {hidden > 0 ? (
                <Badge variant="secondary" className="shrink-0 px-1.5 text-[0.6875rem]">
                    +{hidden}
                </Badge>
            ) : null}
        </span>
    )
}
