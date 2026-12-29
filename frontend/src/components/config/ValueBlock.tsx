import { useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { formatNumber } from '@/lib/format'
import { cn } from '@/lib/utils'

/** Characters rendered before the reader asks for the rest. A ConfigMap value can be a megabyte. */
const PREVIEW_CHARACTERS = 20_000

interface ValueBlockProps {
    value: string
    /** Accessible name of the block: "Value of nginx.conf". */
    label: string
    /** Shown instead of an empty block. */
    emptyLabel?: string
    className?: string
}

/**
 * A value of unknown size in a monospace block. Long lines wrap, the block is capped in height and
 * scrolls inside itself, and a very large value is cut to a preview until the reader asks for all
 * of it, so one value can never stretch or freeze the panel around it.
 */
export function ValueBlock({ value, label, emptyLabel = 'Empty value', className }: ValueBlockProps) {
    const [showAll, setShowAll] = useState(false)
    const ref = useRef<HTMLPreElement>(null)
    const [scrollable, setScrollable] = useState(false)

    const isCut = !showAll && value.length > PREVIEW_CHARACTERS
    const text = isCut ? value.slice(0, PREVIEW_CHARACTERS) : value

    // A block that scrolls must be reachable from the keyboard; one that fits must not add a tab stop.
    useLayoutEffect(() => {
        const element = ref.current
        if (!element) return
        const measure = () => setScrollable(element.scrollHeight > element.clientHeight + 1)
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(element)
        return () => observer.disconnect()
    }, [text])

    if (value === '') {
        return <p className={cn('px-3 py-2 text-xs text-muted-foreground', className)}>{emptyLabel}</p>
    }

    return (
        <div className={className}>
            <pre
                ref={ref}
                tabIndex={scrollable ? 0 : undefined}
                role={scrollable ? 'region' : undefined}
                aria-label={scrollable ? label : undefined}
                className="max-h-64 overflow-y-auto whitespace-pre-wrap px-3 py-2 font-mono text-xs leading-5 [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
                {text}
            </pre>
            {isCut ? (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-1.5">
                    <p className="text-xs tabular-nums text-muted-foreground">
                        Showing the first {formatNumber(PREVIEW_CHARACTERS)} of {formatNumber(value.length)} characters. Copy takes all of them.
                    </p>
                    <Button variant="outline" size="sm" onClick={() => setShowAll(true)}>
                        Show everything
                    </Button>
                </div>
            ) : null}
        </div>
    )
}
